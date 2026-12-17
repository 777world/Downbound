using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

static class Program
{
    const int MaxInput = 262144;
    const uint NoUi = 1;
    [StructLayout(LayoutKind.Sequential)]
    struct Blob { public int Size; public IntPtr Data; }
    [DllImport("crypt32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    [return:MarshalAs(UnmanagedType.Bool)]
    static extern bool CryptProtectData(ref Blob input,string description,ref Blob entropy,IntPtr reserved,IntPtr prompt,uint flags,out Blob output);
    [DllImport("crypt32.dll",SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)]
    static extern bool CryptUnprotectData(ref Blob input,IntPtr description,ref Blob entropy,IntPtr reserved,IntPtr prompt,uint flags,out Blob output);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr p);
    static void ClearNative(Blob blob)
    {
        if(blob.Data==IntPtr.Zero)return;
        for(int i=0;i<blob.Size;i++)Marshal.WriteByte(blob.Data,i,0);
    }
    static byte[] Transform(byte[] data,byte[] entropy,bool seal)
    {
        var input = new Blob(); var binding = new Blob(); var output = new Blob();
        try {
            input.Size=data.Length; input.Data=Marshal.AllocHGlobal(input.Size);
            Marshal.Copy(data,0,input.Data,input.Size);
            binding.Size=entropy.Length; binding.Data=Marshal.AllocHGlobal(binding.Size);
            Marshal.Copy(entropy,0,binding.Data,binding.Size);
            bool success=seal?CryptProtectData(ref input,"Downbound isolated vault experiment",ref binding,IntPtr.Zero,IntPtr.Zero,NoUi,out output)
                :CryptUnprotectData(ref input,IntPtr.Zero,ref binding,IntPtr.Zero,IntPtr.Zero,NoUi,out output);
            if(!success||output.Size<1||output.Size>MaxInput)throw new CryptographicException("DPAPI operation failed.");
            byte[] result=new byte[output.Size];Marshal.Copy(output.Data,result,0,result.Length);return result;
        } finally {
            ClearNative(input);if(input.Data!=IntPtr.Zero)Marshal.FreeHGlobal(input.Data);
            ClearNative(binding);if(binding.Data!=IntPtr.Zero)Marshal.FreeHGlobal(binding.Data);
            ClearNative(output);if(output.Data!=IntPtr.Zero)LocalFree(output.Data);
        }
    }
    static async Task<int> Main(string[] args)
    {
        byte[]? data=null, result=null, entropy=null;
        try {
            if(!OperatingSystem.IsWindows()||args.Length!=2||args[0] is not ("seal" or "unseal")||!Guid.TryParseExact(args[1],"D",out var id))return 2;
            entropy=SHA256.HashData(Encoding.UTF8.GetBytes("Downbound experimental supervisor vault v1:"+id.ToString("D")));
            using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(5));
            using var input=Console.OpenStandardInput();
            byte[] header=new byte[4];
            await input.ReadExactlyAsync(header,deadline.Token);
            int length=System.Buffers.Binary.BinaryPrimitives.ReadInt32LittleEndian(header);
            if(length<1||length>MaxInput)return 2;
            data=new byte[length];await input.ReadExactlyAsync(data,deadline.Token);
            if(await input.ReadAsync(header.AsMemory(0,1),deadline.Token)!=0)return 2;
            result=Transform(data,entropy,args[0]=="seal");
            using var output=Console.OpenStandardOutput();
            System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(header,result.Length);
            await output.WriteAsync(header,deadline.Token);await output.WriteAsync(result,deadline.Token);await output.FlushAsync(deadline.Token);
            return 0;
        } catch(Exception e) when(e is IOException or CryptographicException or OperationCanceledException or UnauthorizedAccessException) {
            Console.Error.WriteLine("Credential protection unavailable or rejected.");return 3;
        } finally {
            if(data!=null)CryptographicOperations.ZeroMemory(data);
            if(result!=null)CryptographicOperations.ZeroMemory(result);
            if(entropy!=null)CryptographicOperations.ZeroMemory(entropy);
        }
    }
}
