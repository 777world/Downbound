using System.Buffers.Binary;
using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

static class Program
{
    const int MaxFrame = 8192;
    const int DeadlineMs = 3000;
    static string Stage = "startup";
    static readonly UTF8Encoding Utf8 = new(false, true);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetNamedPipeClientSessionId(SafePipeHandle pipe, out uint session);

    static async Task<byte[]> ReadFrame(Stream stream, CancellationToken token)
    {
        byte[] header = new byte[4];
        await stream.ReadExactlyAsync(header, token);
        int length = BinaryPrimitives.ReadInt32LittleEndian(header);
        if (length < 1 || length > MaxFrame) throw new InvalidDataException("Invalid frame length.");
        byte[] payload = new byte[length];
        await stream.ReadExactlyAsync(payload, token);
        return payload;
    }
    static async Task WriteFrame(Stream stream, byte[] payload, CancellationToken token)
    {
        if (payload.Length < 1 || payload.Length > MaxFrame) throw new InvalidDataException("Invalid frame length.");
        byte[] header = new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(header, payload.Length);
        await stream.WriteAsync(header, token);
        await stream.WriteAsync(payload, token);
        await stream.FlushAsync(token);
    }
    static byte[] Proof(byte[] key, string role, string name, byte[] serverNonce, byte[] clientNonce)
    {
        byte[] context = Utf8.GetBytes("Downbound-pipe-experiment-v1:" + role + ":" + name + ":");
        byte[] message = [.. context, .. serverNonce, .. clientNonce];
        return HMACSHA256.HashData(key, message);
    }
    static async Task AuthenticateServer(NamedPipeServerStream pipe, byte[] key, string name, CancellationToken token)
    {
        if (!GetNamedPipeClientSessionId(pipe.SafePipeHandle, out uint session) || session != (uint)Process.GetCurrentProcess().SessionId)
            throw new UnauthorizedAccessException("Client session mismatch.");
        byte[] serverNonce = RandomNumberGenerator.GetBytes(32);
        await WriteFrame(pipe, serverNonce, token);
        byte[] response = await ReadFrame(pipe, token);
        if (response.Length != 64) throw new UnauthorizedAccessException();
        byte[] clientNonce = response[..32];
        if (!CryptographicOperations.FixedTimeEquals(response.AsSpan(32), Proof(key,"client",name,serverNonce,clientNonce)))
            throw new UnauthorizedAccessException();
        await WriteFrame(pipe, Proof(key,"server",name,serverNonce,clientNonce), token);
    }
    static async Task AuthenticateClient(NamedPipeClientStream pipe, byte[] key, string name, uint expectedPid, CancellationToken token)
    {
        Stage = "verify server process";
        if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out uint pid) || pid != expectedPid)
            throw new UnauthorizedAccessException("Server process mismatch.");
        Stage = "read server challenge";
        byte[] serverNonce = await ReadFrame(pipe,token);
        if (serverNonce.Length != 32) throw new UnauthorizedAccessException("Server challenge length mismatch.");
        byte[] clientNonce = RandomNumberGenerator.GetBytes(32);
        Stage = "send client proof";
        await WriteFrame(pipe,[.. clientNonce,.. Proof(key,"client",name,serverNonce,clientNonce)],token);
        Stage = "read server proof";
        byte[] proof = await ReadFrame(pipe,token);
        if (!CryptographicOperations.FixedTimeEquals(proof,Proof(key,"server",name,serverNonce,clientNonce)))
            throw new UnauthorizedAccessException("Server proof mismatch.");
    }
    static async Task Server(string name, int connections, byte[] key, Stream input, Stream output)
    {
        // A single persistent handle prevents a gap in pipe ownership between clients.
        using var pipe = new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly);
        using var lifetime = new CancellationTokenSource(TimeSpan.FromSeconds(45));
        await WriteFrame(output,JsonSerializer.SerializeToUtf8Bytes(new { ready=true, pid=Environment.ProcessId }),lifetime.Token);
        for (int i=0;i<connections;i++)
        {
            await pipe.WaitForConnectionAsync(lifetime.Token);
            bool forwarded = false;
            try
            {
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
                deadline.CancelAfter(DeadlineMs);
                await AuthenticateServer(pipe,key,name,deadline.Token);
                byte[] request = await ReadFrame(pipe,deadline.Token);
                // Only authenticated, bounded frames reach the owning test supervisor.
                forwarded = true;
                await WriteFrame(output,request,deadline.Token);
                byte[] reply = await ReadFrame(input,deadline.Token);
                await WriteFrame(pipe,reply,deadline.Token);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidDataException or OperationCanceledException)
            { if (forwarded) throw; Console.Error.WriteLine("Connection rejected or expired: " + e.GetType().Name); }
            finally { pipe.Disconnect(); }
        }
    }
    static async Task Client(string name,uint pid,string mode,byte[] key,Stream input,Stream output)
    {
        using var pipe = new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly,System.Security.Principal.TokenImpersonationLevel.Identification);
        using var deadline = new CancellationTokenSource(DeadlineMs);
        Stage = "connect to server";
        await pipe.ConnectAsync(deadline.Token);
        await AuthenticateClient(pipe,key,name,pid,deadline.Token);
        if(mode=="oversize")
        {
            byte[] invalid=new byte[4];
            BinaryPrimitives.WriteInt32LittleEndian(invalid,MaxFrame+1);
            await pipe.WriteAsync(invalid,deadline.Token);
            await pipe.FlushAsync(deadline.Token);
            // The server must disconnect before forwarding the frame.
            await ReadFrame(pipe,deadline.Token);
            throw new InvalidOperationException("Oversized frame was accepted.");
        }
        if(mode=="session"||mode=="long-session")
        {
            using var lifetime=mode=="long-session"?new CancellationTokenSource():new CancellationTokenSource(TimeSpan.FromSeconds(120));
            await WriteFrame(output,JsonSerializer.SerializeToUtf8Bytes(new { ready=true }),lifetime.Token);
            for(int i=0;mode=="long-session"||i<2048;i++)
            {
                using var operation=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
                operation.CancelAfter(mode=="long-session"?55000:3000);
                byte[] header=new byte[4];
                int first=await input.ReadAsync(header.AsMemory(0,1),operation.Token);
                if(first==0)return;
                operation.CancelAfter(3000);
                await input.ReadExactlyAsync(header.AsMemory(1),operation.Token);
                int length=BinaryPrimitives.ReadInt32LittleEndian(header);
                if(length<1||length>MaxFrame)throw new InvalidDataException("Invalid session frame.");
                byte[] body=new byte[length];
                await input.ReadExactlyAsync(body,operation.Token);
                await WriteFrame(pipe,body,operation.Token);
                await WriteFrame(output,await ReadFrame(pipe,operation.Token),operation.Token);
            }
            return;
        }
        Stage = "read request from test";
        byte[] request=await ReadFrame(input,deadline.Token);
        Stage = "send request to native helper";
        await WriteFrame(pipe,request,deadline.Token);
        Stage = "read native helper response";
        await WriteFrame(output,await ReadFrame(pipe,deadline.Token),deadline.Token);
    }
    static async Task<int> Main(string[] args)
    {
        byte[]? key=null;
        try
        {
            if(!OperatingSystem.IsWindows()||args.Length<3||!System.Text.RegularExpressions.Regex.IsMatch(args[1],@"^downbound-test-[0-9a-f]{32}$"))return 2;
            Stream input=Console.OpenStandardInput(),output=Console.OpenStandardOutput();
            using var deadline=new CancellationTokenSource(DeadlineMs);
            key=await ReadFrame(input,deadline.Token);
            if(key.Length!=32)return 2;
            if(args[0]=="server"&&args.Length==3&&int.TryParse(args[2],out int n)&&n is >=1 and <=16)
                await Server(args[1],n,key,input,output);
            else if(args[0]=="client"&&args.Length==4&&uint.TryParse(args[2],out uint pid)&&args[3] is "request" or "oversize" or "session" or "long-session")
                await Client(args[1],pid,args[3],key,input,output);
            else return 2;
            return 0;
        }
        catch(Exception e) when(e is IOException or UnauthorizedAccessException or InvalidDataException or OperationCanceledException or CryptographicException)
        {Console.Error.WriteLine($"Pipe operation rejected or expired at {Stage}: {e.GetType().Name}: {e.Message}");return 3;}
        finally {if(key!=null)CryptographicOperations.ZeroMemory(key);}
    }
}
