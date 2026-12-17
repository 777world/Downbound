using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;

sealed class TrayProbe : ApplicationContext
{
    readonly NotifyIcon icon;
    readonly Icon brand;
    readonly ContextMenuStrip menu;
    readonly System.Windows.Forms.Timer timer;
    readonly ConcurrentQueue<string> commands = new();
    readonly string electron, script, root;
    readonly Stopwatch lifetime = Stopwatch.StartNew();
    Process? client;
    int launches;
    bool exiting;
    public int Result { get; private set; }
    static void Report(string state, int pid=0, int launches=0)
    {
        using var current=Process.GetCurrentProcess();
        current.Refresh();
        Console.WriteLine(JsonSerializer.Serialize(new { state,pid,launches,workingSetBytes=current.WorkingSet64,privateBytes=current.PrivateMemorySize64 }));
    }
    public TrayProbe(string electronPath,string fixturePath,string iconPath,string testRoot)
    {
        electron=electronPath;script=fixturePath;root=testRoot;
        brand=new Icon(iconPath);
        menu=new ContextMenuStrip();
        menu.Items.Add("Show Downbound (test)",null,(_,_)=>ShowClient());
        menu.Items.Add("Quit test tray",null,(_,_)=>Quit());
        icon=new NotifyIcon { Icon=brand,Text="Downbound background test",ContextMenuStrip=menu,Visible=true };
        icon.MouseClick+=(_,e)=>{if(e.Button==MouseButtons.Left)ShowClient();};
        timer=new System.Windows.Forms.Timer { Interval=50 };
        timer.Tick+=(_,_)=>Tick();
        timer.Start();
        _=Task.Run(()=>{
            try {
                while(Console.ReadLine() is string line)
                {
                    if(line is not ("show" or "quit")) {commands.Enqueue("invalid");break;}
                    if(commands.Count>=8){commands.Enqueue("invalid");break;}
                    commands.Enqueue(line);
                }
            } finally {commands.Enqueue("eof");}
        });
        Report("ready",Environment.ProcessId);
    }
    void ShowClient()
    {
        if(exiting)return;
        if(client!=null)
        {
            Report("already-running",client.Id,launches);return;
        }
        try {
            var start=new ProcessStartInfo(electron){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Path.GetDirectoryName(script)!};
            start.ArgumentList.Add(script);
            start.ArgumentList.Add(Path.Combine(root,"profile"));
            start.ArgumentList.Add(Path.Combine(root,$"client-{launches+1}.json"));
            client=Process.Start(start)??throw new InvalidOperationException("Fixture launch failed.");
            launches++;
            Report("launched",client.Id,launches);
        } catch(Exception ex) when(ex is System.ComponentModel.Win32Exception or InvalidOperationException or IOException)
        { Report("launch-failed");Stop(1); }
    }
    void Quit()
    {
        if(exiting)return;
        if(client!=null){Report("quit-busy",client.Id,launches);return;}
        // This helper has no authority to kill or stop the transfer owner.
        Report("quit-request",Environment.ProcessId,launches);
        Stop(0);
    }
    void Tick()
    {
        if(exiting)return;
        if(client is not null&&client.HasExited)
        {
            int code=client.ExitCode,pid=client.Id;
            client.Dispose();client=null;
            Report(code==0?"client-closed":"client-failed",pid,launches);
            if(code!=0){Stop(1);return;}
        }
        if(lifetime.Elapsed>TimeSpan.FromSeconds(40)){Report("deadline");Stop(1);return;}
        if(commands.TryDequeue(out string? command))
        {
            if(command=="show")ShowClient();
            else if(command=="quit")Quit();
            else Stop(1);
        }
    }
    void Stop(int result)
    {
        if(exiting)return;
        exiting=true;Result=result;
        timer.Stop();icon.Visible=false;
        // On failure the fixture has its own short exit timer. Never terminate
        // an unverified process or claim the transfer supervisor has stopped.
        client?.Dispose();client=null;
        ExitThread();
    }
    protected override void Dispose(bool disposing)
    {
        if(disposing){timer.Dispose();icon.Dispose();menu.Dispose();brand.Dispose();client?.Dispose();}
        base.Dispose(disposing);
    }
}
static class Program
{
    [STAThread] static int Main(string[] args)
    {
        if(!OperatingSystem.IsWindows()||args.Length!=4||args.Any(p=>!Path.IsPathFullyQualified(p))||
            !File.Exists(args[0])||!File.Exists(args[1])||!File.Exists(args[2])||!Directory.Exists(args[3]))return 2;
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using var tray=new TrayProbe(args[0],args[1],args[2],args[3]);
        Application.Run(tray);
        return tray.Result;
    }
}
