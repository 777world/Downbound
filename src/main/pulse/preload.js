const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("pulse",{
  snapshot:()=>ipcRenderer.invoke("pulse:snapshot"),
  control:(action,id)=>ipcRenderer.invoke("pulse:control",action,id)
});

