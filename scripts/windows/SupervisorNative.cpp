#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <sddl.h>
#include <bcrypt.h>
#include <wincrypt.h>
#include <atomic>
#include <condition_variable>
#include <mutex>
#include <thread>
#include <vector>
#include <string>
#include <array>
#include <stdexcept>
#include <iostream>
#include <cstdint>
#include <cstring>
#include <chrono>
#include <algorithm>

using Bytes=std::vector<unsigned char>;
struct Handle {
 HANDLE v=INVALID_HANDLE_VALUE;
 explicit Handle(HANDLE h=INVALID_HANDLE_VALUE):v(h){}
 ~Handle(){if(v&&v!=INVALID_HANDLE_VALUE)CloseHandle(v);}
 Handle(const Handle&)=delete;Handle& operator=(const Handle&)=delete;
 operator HANDLE() const{return v;}
 bool ok() const{return v&&v!=INVALID_HANDLE_VALUE;}
};
constexpr DWORD MaxFrame=8192;
constexpr UINT TrayMessage=WM_APP+1;
struct Probe {
 std::wstring name,electron,script,root;
 Handle stopEvent{CreateEventW(nullptr,TRUE,FALSE,nullptr)};
 Handle pipe;
 std::array<unsigned char,32> key{};
 std::mutex outputMutex,replyMutex;
 std::condition_variable replyCv;
 Bytes reply;
 bool waiting=false;
 std::atomic<bool> failed{false},stopping{false};
 HWND window=nullptr;
 NOTIFYICONDATAW icon{};
 bool registered=false,longSession=true,packaged=false;
 HANDLE child=nullptr;
 DWORD childPid=0;
 int launches=0;
 ULONGLONG started=GetTickCount64();
 std::thread broker;
 DWORD pendingLength=0;
 ULONGLONG pendingSince=0;
 HANDLE in=GetStdHandle(STD_INPUT_HANDLE),out=GetStdHandle(STD_OUTPUT_HANDLE);
 ~Probe(){halt();if(broker.joinable())broker.join();if(registered)Shell_NotifyIconW(NIM_DELETE,&icon);if(child)CloseHandle(child);if(icon.hIcon)DestroyIcon(icon.hIcon);SecureZeroMemory(key.data(),key.size());}
 void halt(){stopping=true;SetEvent(stopEvent);replyCv.notify_all();}
 void trace(const char* message){if(GetEnvironmentVariableW(L"DOWNBOUND_SUPERVISOR_TRACE",nullptr,0)>0)std::cerr<<"[downbound-pipe] "<<message<<std::endl;}
 static bool syncRead(HANDLE h,void* b,DWORD n){auto p=static_cast<unsigned char*>(b);while(n){DWORD got=0;if(!ReadFile(h,p,n,&got,nullptr)||!got)return false;p+=got;n-=got;}return true;}
 static bool syncWrite(HANDLE h,const void* b,DWORD n){auto p=static_cast<const unsigned char*>(b);while(n){DWORD got=0;if(!WriteFile(h,p,n,&got,nullptr)||!got)return false;p+=got;n-=got;}return true;}
 bool send(const Bytes& b){std::lock_guard<std::mutex> lock(outputMutex);DWORD n=static_cast<DWORD>(b.size());return n&&n<=MaxFrame&&syncWrite(out,&n,4)&&syncWrite(out,b.data(),n);}
 bool send(const std::string& s){return send(Bytes(s.begin(),s.end()));}
 void event(const char* state,DWORD pid=0){if(!send(std::string("{\"event\":\"")+state+"\",\"pid\":"+std::to_string(pid)+",\"launches\":"+std::to_string(launches)+"}")){failed=true;halt();}}
 bool io(bool write,void* b,DWORD n,ULONGLONG end){
  auto p=static_cast<unsigned char*>(b);
  while(n&&!stopping){
   Handle done(CreateEventW(nullptr,TRUE,FALSE,nullptr));if(!done.ok())return false;
   OVERLAPPED ov{};ov.hEvent=done;DWORD got=0;
   BOOL ok=write?WriteFile(pipe,p,n,&got,&ov):ReadFile(pipe,p,n,&got,&ov);
   if(!ok){
    if(GetLastError()!=ERROR_IO_PENDING)return false;
    HANDLE events[]={done,stopEvent};ULONGLONG now=GetTickCount64();
    DWORD wait=WaitForMultipleObjects(2,events,FALSE,now<end?static_cast<DWORD>(end-now):0);
    if(wait!=WAIT_OBJECT_0){CancelIoEx(pipe,&ov);GetOverlappedResult(pipe,&ov,&got,TRUE);return false;}
    if(!GetOverlappedResult(pipe,&ov,&got,FALSE))return false;
   }
   if(!got)return false;p+=got;n-=got;
  }
  return n==0;
 }
 bool readFrame(Bytes& b,ULONGLONG end){DWORD n=0;if(!io(false,&n,4,end)||n<1||n>MaxFrame)return false;b.resize(n);return io(false,b.data(),n,end);}
 bool writeFrame(const Bytes& b,ULONGLONG end){DWORD n=static_cast<DWORD>(b.size());return n&&n<=MaxFrame&&io(true,&n,4,end)&&io(true,const_cast<unsigned char*>(b.data()),n,end);}
 static Bytes tokenInfo(HANDLE token,TOKEN_INFORMATION_CLASS cls){DWORD n=0;GetTokenInformation(token,cls,nullptr,0,&n);if(!n||n>65536)throw std::runtime_error("token");Bytes b(n);if(!GetTokenInformation(token,cls,b.data(),n,&n))throw std::runtime_error("token");return b;}
 bool sameIdentity(){
  DWORD session=0,peerSession=0,peerPid=0;
  if(!ProcessIdToSessionId(GetCurrentProcessId(),&session)||
     !GetNamedPipeClientProcessId(pipe,&peerPid)||!peerPid||
     !ProcessIdToSessionId(peerPid,&peerSession)||session!=peerSession)return false;
  HANDLE raw=nullptr;if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&raw))return false;Handle self(raw);
  Handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,peerPid));
  if(!process.ok()||!OpenProcessToken(process,TOKEN_QUERY,&raw))return false;Handle other(raw);
  try{
   auto a=tokenInfo(self,TokenUser),b=tokenInfo(other,TokenUser);
   auto ae=tokenInfo(self,TokenElevation),be=tokenInfo(other,TokenElevation);
   return EqualSid(reinterpret_cast<TOKEN_USER*>(a.data())->User.Sid,reinterpret_cast<TOKEN_USER*>(b.data())->User.Sid)&&
    reinterpret_cast<TOKEN_ELEVATION*>(ae.data())->TokenIsElevated==reinterpret_cast<TOKEN_ELEVATION*>(be.data())->TokenIsElevated;
  }catch(...){return false;}
 }

 Bytes proof(const char* role,const Bytes& nonce,const Bytes& clientNonce){
  std::string prefix="Downbound-pipe-experiment-v1:"+std::string(role)+":"+std::string(name.begin(),name.end())+":";
  Bytes message(prefix.begin(),prefix.end());message.insert(message.end(),nonce.begin(),nonce.end());message.insert(message.end(),clientNonce.begin(),clientNonce.end());
  BCRYPT_ALG_HANDLE alg=nullptr;BCRYPT_HASH_HANDLE hash=nullptr;Bytes result(32);
  if(BCryptOpenAlgorithmProvider(&alg,BCRYPT_SHA256_ALGORITHM,nullptr,BCRYPT_ALG_HANDLE_HMAC_FLAG)<0)throw std::runtime_error("HMAC");
  NTSTATUS status=BCryptCreateHash(alg,&hash,nullptr,0,key.data(),static_cast<ULONG>(key.size()),0);
  if(status>=0)status=BCryptHashData(hash,message.data(),static_cast<ULONG>(message.size()),0);
  if(status>=0)status=BCryptFinishHash(hash,result.data(),static_cast<ULONG>(result.size()),0);
  if(hash)BCryptDestroyHash(hash);BCryptCloseAlgorithmProvider(alg,0);
  if(status<0)throw std::runtime_error("HMAC");return result;
 }
 bool authenticate(ULONGLONG end){
  Bytes nonce(32),response;
  if(BCryptGenRandom(nullptr,nonce.data(),32,BCRYPT_USE_SYSTEM_PREFERRED_RNG)<0){trace("challenge generation failed");return false;}
  if(!writeFrame(nonce,end)){trace("challenge write failed");return false;}
  if(!readFrame(response,end)){trace("client proof read failed");return false;}
  if(response.size()!=64){trace("client proof length rejected");return false;}
  if(!sameIdentity()){trace("client process identity rejected");return false;}
  Bytes cn(response.begin(),response.begin()+32),expected=proof("client",nonce,cn);
  unsigned char diff=0;for(size_t i=0;i<32;i++)diff|=expected[i]^response[32+i];
  if(diff){trace("client HMAC proof rejected");return false;}
  if(!writeFrame(proof("server",nonce,cn),end)){trace("server proof write failed");return false;}
  return true;
 }
 bool connect(){
  Handle done(CreateEventW(nullptr,TRUE,FALSE,nullptr));if(!done.ok())return false;
  OVERLAPPED ov{};ov.hEvent=done;BOOL ok=ConnectNamedPipe(pipe,&ov);
  if(ok)return true;DWORD err=GetLastError();if(err==ERROR_PIPE_CONNECTED)return true;if(err!=ERROR_IO_PENDING)return false;
  HANDLE events[]={done,stopEvent};DWORD wait=WaitForMultipleObjects(2,events,FALSE,INFINITE),n=0;
  if(wait!=WAIT_OBJECT_0){CancelIoEx(pipe,&ov);GetOverlappedResult(pipe,&ov,&n,TRUE);return false;}
  return GetOverlappedResult(pipe,&ov,&n,FALSE)!=FALSE;
 }
 void serve(){
  try{
   while(!stopping){
    if(!connect()){if(!stopping)failed=true;break;}
    ULONGLONG end=GetTickCount64()+3000;
    if(authenticate(end)){
     // Authenticate once; only one bounded request may await the owner.
     // EOF or an idle peer releases the pipe for the next client.
     for(unsigned frames=0;(longSession||frames<2048)&&!stopping;frames++){
      end=GetTickCount64()+3000;Bytes request,answer;
      if(longSession){
       // Idle wait is distinct from the partial-frame and owner-response deadline.
       DWORD size=0;auto first=reinterpret_cast<unsigned char*>(&size);
       if(!io(false,first,1,GetTickCount64()+60000))break;
       end=GetTickCount64()+3000;
       if(!io(false,first+1,3,end)||size<1||size>MaxFrame)break;
       request.resize(size);if(!io(false,request.data(),size,end))break;
      }else if(!readFrame(request,end))break;
      {std::lock_guard<std::mutex> lock(replyMutex);waiting=true;reply.clear();}
      if(!send(request)){failed=true;halt();break;}
      {std::unique_lock<std::mutex> lock(replyMutex);auto now=GetTickCount64();if(!replyCv.wait_for(lock,std::chrono::milliseconds(now<end?end-now:0),[&]{return !reply.empty()||stopping.load();})||stopping){if(!stopping)failed=true;halt();break;}answer=std::move(reply);waiting=false;}
      // The owner response is consumed. A peer disappearing now is safe:
      // never replay its request and never reuse the reply for another peer.
      if(!writeFrame(answer,end))break;
     }
    }
    DisconnectNamedPipe(pipe);
   }
  }catch(...){failed=true;}
  halt();
 }
 bool createPipe(){
  HANDLE raw=nullptr;if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&raw))return false;Handle token(raw);
  auto userInfo=tokenInfo(token,TokenUser),ownerInfo=tokenInfo(token,TokenOwner);
  LPWSTR userSid=nullptr,ownerSid=nullptr;
  if(!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(userInfo.data())->User.Sid,&userSid))return false;
  if(!ConvertSidToStringSidW(reinterpret_cast<TOKEN_OWNER*>(ownerInfo.data())->Owner,&ownerSid)){LocalFree(userSid);return false;}
  std::wstring sddl=L"O:"+std::wstring(ownerSid)+L"D:P(A;;GA;;;"+std::wstring(userSid)+L")";
  LocalFree(ownerSid);LocalFree(userSid);
  PSECURITY_DESCRIPTOR sd=nullptr;if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(),SDDL_REVISION_1,&sd,nullptr))return false;
  SECURITY_ATTRIBUTES sa{sizeof(sa),sd,FALSE};std::wstring full=L"\\\\.\\pipe\\"+name;
  pipe.v=CreateNamedPipeW(full.c_str(),PIPE_ACCESS_DUPLEX|FILE_FLAG_OVERLAPPED|FILE_FLAG_FIRST_PIPE_INSTANCE,PIPE_TYPE_BYTE|PIPE_READMODE_BYTE|PIPE_WAIT|PIPE_REJECT_REMOTE_CLIENTS,1,MaxFrame+4,MaxFrame+4,0,&sa);LocalFree(sd);return pipe.ok();
 }
 static std::wstring quote(const std::wstring& s){std::wstring result=L"\"";size_t slashes=0;for(wchar_t c:s){if(c==L'\\'){slashes++;continue;}if(c==L'"'){result.append(slashes*2+1,L'\\');result+=c;}else{result.append(slashes,L'\\');result+=c;}slashes=0;}result.append(slashes*2,L'\\');return result+L"\"";}
 void show(){
  if(child){event("already-running",childPid);return;}
  std::wstring cmd=quote(electron)+L" --supervisor-background "+quote(root);
  STARTUPINFOW si{};si.cb=sizeof(si);PROCESS_INFORMATION pi{};
  if(!CreateProcessW(electron.c_str(),cmd.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,nullptr,nullptr,&si,&pi)){failed=true;halt();return;}
  CloseHandle(pi.hThread);child=pi.hProcess;childPid=pi.dwProcessId;launches++;event("launched",childPid);
 }
 void quit(){event("quit-request",GetCurrentProcessId());}
 void tick(){
  if(child&&WaitForSingleObject(child,0)==WAIT_OBJECT_0){DWORD code=1;GetExitCodeProcess(child,&code);CloseHandle(child);child=nullptr;event(code==0?"client-closed":"client-failed",childPid);if(code&&!packaged){failed=true;halt();}}
  if(stopping||(!longSession&&GetTickCount64()-started>50000)){if(!stopping)failed=true;halt();PostQuitMessage(0);return;}
  DWORD available=0;if(!PeekNamedPipe(in,nullptr,0,nullptr,&available,nullptr)){failed=true;halt();return;}
  if(!pendingLength&&available>=4){if(!syncRead(in,&pendingLength,4)||pendingLength<1||pendingLength>MaxFrame){failed=true;halt();return;}pendingSince=GetTickCount64();available-=4;}
  if(pendingLength&&available>=pendingLength){Bytes b(pendingLength);if(!syncRead(in,b.data(),pendingLength)){failed=true;halt();return;}pendingLength=0;
   if(b.size()==1&&b[0]=='S')show();else if(b.size()==1&&b[0]=='Q')halt();
   else if(b.size()>1&&b[0]=='R'){std::lock_guard<std::mutex> lock(replyMutex);if(!waiting||!reply.empty()){failed=true;halt();return;}reply.assign(b.begin()+1,b.end());replyCv.notify_one();}
   else{failed=true;halt();}
  }else if(pendingLength&&GetTickCount64()-pendingSince>3000){failed=true;halt();}
 }
 static LRESULT CALLBACK wnd(HWND hwnd,UINT msg,WPARAM w,LPARAM l){
  Probe* p=reinterpret_cast<Probe*>(GetWindowLongPtrW(hwnd,GWLP_USERDATA));
  if(msg==WM_NCCREATE){p=static_cast<Probe*>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams);SetWindowLongPtrW(hwnd,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(p));}
  if(!p)return DefWindowProcW(hwnd,msg,w,l);
  if(msg==WM_TIMER){p->tick();return 0;}
  if(msg==TrayMessage){if(l==WM_LBUTTONUP)p->show();else if(l==WM_RBUTTONUP){POINT point{};GetCursorPos(&point);HMENU menu=CreatePopupMenu();if(menu){AppendMenuW(menu,MF_STRING,1,L"Open Downbound");AppendMenuW(menu,MF_STRING,2,L"Quit Downbound");SetForegroundWindow(hwnd);UINT selected=TrackPopupMenu(menu,TPM_RETURNCMD|TPM_RIGHTBUTTON,point.x,point.y,0,hwnd,nullptr);DestroyMenu(menu);if(selected==1)p->show();else if(selected==2)p->quit();}}return 0;}
  if(msg==WM_CLOSE){p->quit();return 0;}return DefWindowProcW(hwnd,msg,w,l);
 }
 int run(const std::wstring& iconPath){
  DWORD n=0;if(!stopEvent.ok()||!syncRead(in,&n,4)||n!=32||!syncRead(in,key.data(),32)||!createPipe())return 2;
  WNDCLASSW wc{};wc.lpfnWndProc=wnd;wc.hInstance=GetModuleHandleW(nullptr);wc.lpszClassName=L"DownboundCandidateTray";if(!RegisterClassW(&wc))return 2;
  window=CreateWindowExW(0,wc.lpszClassName,L"Downbound",WS_OVERLAPPED,0,0,0,0,nullptr,nullptr,wc.hInstance,this);if(!window)return 2;
  icon.cbSize=sizeof(icon);icon.hWnd=window;icon.uID=1;icon.uFlags=NIF_ICON|NIF_MESSAGE|NIF_TIP;icon.uCallbackMessage=TrayMessage;icon.hIcon=static_cast<HICON>(LoadImageW(nullptr,iconPath.c_str(),IMAGE_ICON,GetSystemMetrics(SM_CXSMICON),GetSystemMetrics(SM_CYSMICON),LR_LOADFROMFILE));lstrcpynW(icon.szTip,L"Downbound",ARRAYSIZE(icon.szTip));
  if(!icon.hIcon||!Shell_NotifyIconW(NIM_ADD,&icon))return 2;registered=true;
  broker=std::thread([this]{serve();});
  if(!send("{\"ready\":true,\"pid\":"+std::to_string(GetCurrentProcessId())+"}")||!SetTimer(window,1,10,nullptr)){failed=true;halt();return 2;}
  MSG msg{};while(GetMessageW(&msg,nullptr,0,0)>0){TranslateMessage(&msg);DispatchMessageW(&msg);}
  KillTimer(window,1);halt();if(broker.joinable())broker.join();Shell_NotifyIconW(NIM_DELETE,&icon);registered=false;DestroyWindow(window);return failed?1:0;
 }
};
static bool validName(const std::wstring& n){
 return n.size()==47&&n.substr(0,15)==L"downbound-test-"&&n.find_first_not_of(L"0123456789abcdef",15)==std::wstring::npos;
}
static bool writeStd(const Bytes& b){DWORD n=static_cast<DWORD>(b.size());return n&&n<=MaxFrame&&Probe::syncWrite(GetStdHandle(STD_OUTPUT_HANDLE),&n,4)&&Probe::syncWrite(GetStdHandle(STD_OUTPUT_HANDLE),b.data(),n);}
static bool readStd(Bytes& b){DWORD n=0;return Probe::syncRead(GetStdHandle(STD_INPUT_HANDLE),&n,4)&&n&&n<=MaxFrame&&(b.resize(n),Probe::syncRead(GetStdHandle(STD_INPUT_HANDLE),b.data(),n));}
static bool equals(const Bytes& a,const Bytes& b){if(a.size()!=b.size())return false;unsigned char diff=0;for(size_t i=0;i<a.size();i++)diff|=a[i]^b[i];return diff==0;}
static int protect(bool seal,const std::wstring& binding){
 if(binding.size()>1024)return 2;
 Bytes b;if(!readStd(b))return 2;
 DATA_BLOB input{static_cast<DWORD>(b.size()),b.data()},entropy{static_cast<DWORD>(binding.size()*sizeof(wchar_t)),reinterpret_cast<BYTE*>(const_cast<wchar_t*>(binding.data()))},output{};
 BOOL ok=seal?CryptProtectData(&input,L"Downbound candidate pipe key",&entropy,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&output):CryptUnprotectData(&input,nullptr,&entropy,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&output);
 SecureZeroMemory(b.data(),b.size());
 if(!ok)return 3;
 Bytes result(output.pbData,output.pbData+output.cbData);SecureZeroMemory(output.pbData,output.cbData);LocalFree(output.pbData);
 bool sent=writeStd(result);SecureZeroMemory(result.data(),result.size());return sent?0:3;
}
static int client(const std::wstring& name,DWORD pid){
 Probe p;p.name=name;Bytes key;
 if(!readStd(key)||key.size()!=32)return 2;std::copy(key.begin(),key.end(),p.key.begin());SecureZeroMemory(key.data(),key.size());
 const std::wstring full=L"\\\\.\\pipe\\"+name;
 if(!WaitNamedPipeW(full.c_str(),3000))return 3;
 p.pipe.v=CreateFileW(full.c_str(),GENERIC_READ|GENERIC_WRITE,0,nullptr,OPEN_EXISTING,FILE_FLAG_OVERLAPPED|SECURITY_SQOS_PRESENT|SECURITY_IDENTIFICATION,nullptr);
 if(!p.pipe.ok())return 3;
 ULONG peer=0;DWORD session=0,other=0;
 if(!GetNamedPipeServerProcessId(p.pipe,&peer)||peer!=pid||!ProcessIdToSessionId(GetCurrentProcessId(),&session)||!ProcessIdToSessionId(pid,&other)||session!=other)return 3;
 Handle server(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid));
 HANDLE a=nullptr,b=nullptr;if(!server.ok()||!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&a))return 3;Handle self(a);
 if(!OpenProcessToken(server,TOKEN_QUERY,&b))return 3;Handle remote(b);
 auto su=Probe::tokenInfo(self,TokenUser),ru=Probe::tokenInfo(remote,TokenUser),se=Probe::tokenInfo(self,TokenElevation),re=Probe::tokenInfo(remote,TokenElevation);
 if(!EqualSid(reinterpret_cast<TOKEN_USER*>(su.data())->User.Sid,reinterpret_cast<TOKEN_USER*>(ru.data())->User.Sid)||reinterpret_cast<TOKEN_ELEVATION*>(se.data())->TokenIsElevated!=reinterpret_cast<TOKEN_ELEVATION*>(re.data())->TokenIsElevated)return 3;
 ULONGLONG end=GetTickCount64()+3000;Bytes nonce,cn(32),proof;
 if(!p.readFrame(nonce,end)||nonce.size()!=32||BCryptGenRandom(nullptr,cn.data(),32,BCRYPT_USE_SYSTEM_PREFERRED_RNG)<0)return 3;
 Bytes response=cn;auto mac=p.proof("client",nonce,cn);response.insert(response.end(),mac.begin(),mac.end());
 if(!p.writeFrame(response,end)||!p.readFrame(proof,end)||!equals(proof,p.proof("server",nonce,cn)))return 3;
 if(!p.send("{\"ready\":true}"))return 3;
 for(;;){Bytes request,answer;DWORD length=0,got=0;
  if(!ReadFile(p.in,&length,4,&got,nullptr)||!got)return 0;
  if(got!=4&&!Probe::syncRead(p.in,reinterpret_cast<unsigned char*>(&length)+got,4-got))return 3;
  if(length<1||length>MaxFrame)return 3;request.resize(length);
  if(!Probe::syncRead(p.in,request.data(),length))return 3;
  end=GetTickCount64()+3000;
  if(!p.writeFrame(request,end)||!p.readFrame(answer,end)||!p.send(answer))return 3;
 }
}
static int launchElectronOwner(const std::wstring& exe,const std::wstring& root){
 SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE",nullptr);
 std::wstring command=Probe::quote(exe)+L" --supervisor-engine-owner "+Probe::quote(root);
 STARTUPINFOW si{};si.cb=sizeof(si);PROCESS_INFORMATION pi{};
 if(!CreateProcessW(exe.c_str(),command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW|CREATE_NEW_PROCESS_GROUP,nullptr,nullptr,&si,&pi))return 3;
 CloseHandle(pi.hThread);CloseHandle(pi.hProcess);return 0;
}
static int launchOwner(const std::wstring& exe,const std::wstring& entry,const std::wstring& root){
 if(!SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE",L"1"))return 2;
 std::wstring command=Probe::quote(exe)+L" "+Probe::quote(entry)+L" --supervisor-background-owner "+Probe::quote(root);
 STARTUPINFOW si{};si.cb=sizeof(si);
 PROCESS_INFORMATION pi{};
 if(!CreateProcessW(exe.c_str(),command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW|CREATE_NEW_PROCESS_GROUP,nullptr,nullptr,&si,&pi))return 3;
 CloseHandle(pi.hThread);CloseHandle(pi.hProcess);return 0;
}
int wmain(int argc,wchar_t** argv){
 try{
  if(argc==4&&wcscmp(argv[1],L"launch-engine")==0)return launchElectronOwner(argv[2],argv[3]);
  if(argc==5&&wcscmp(argv[1],L"launch")==0)return launchOwner(argv[2],argv[3],argv[4]);
  if(argc==3&&(std::wstring(argv[1])==L"seal"||std::wstring(argv[1])==L"unseal"))return protect(std::wstring(argv[1])==L"seal",argv[2]);
  if(argc==4&&std::wstring(argv[1])==L"client"&&validName(argv[2])){wchar_t* end=nullptr;unsigned long pid=wcstoul(argv[3],&end,10);if(!pid||!end||*end)return 2;return client(argv[2],pid);}
  if(argc!=6||std::wstring(argv[1])!=L"tray"||!validName(argv[2]))return 2;
  Probe p;p.packaged=true;p.name=argv[2];p.electron=argv[3];p.root=argv[5];SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE",nullptr);return p.run(argv[4]);
 }catch(...){return 2;}
}