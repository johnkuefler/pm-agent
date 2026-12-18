'use strict';
(()=>{
  const status=document.querySelector('#status'),choose=document.querySelector('#choose'),start=document.querySelector('#start'),
    stop=document.querySelector('#stop'),preview=document.querySelector('video'),canvas=document.createElement('canvas');
  const token=location.hash.slice(1);
  history.replaceState(null,'',location.pathname);
  const retry='Type “Nora share screen” in Zoom chat for a new link.';
  let done=false,timer,socket,stream,live=false;
  function finish(message){
    if(done)return;
    done=true;
    clearTimeout(timer);
    stream?.getTracks().forEach(t=>t.stop());
    preview.srcObject=null;
    preview.hidden=choose.hidden=start.hidden=stop.hidden=true;
    canvas.width=0;
    document.body.classList.remove('live');
    status.textContent=message;
    socket?.close();
  }
  if(self!==top||!/^([0-9a-f]{48})$/.test(token))return finish(retry);
  if(!navigator.mediaDevices?.getDisplayMedia)return finish('Open this link in Chrome or Edge on your computer.');
  socket=new WebSocket('wss://'+location.host+'/ws/meeting-screen');
  socket.onopen=()=>socket.send(token);
  socket.onclose=()=>finish('Sharing is off. '+retry);
  socket.onerror=()=>finish('Couldn’t connect to Nora. '+retry);
  const end=()=>finish('Sharing stopped. '+retry);
  addEventListener('pagehide',end);
  stop.onclick=end;
  function frame(){
    if(done||!live)return;
    const track=stream.getVideoTracks()[0];
    if(track.readyState!=='live'||track.muted||!preview.videoWidth)return end();
    const scale=Math.min(1,1280/preview.videoWidth,900/preview.videoHeight);
    canvas.width=preview.videoWidth*scale;canvas.height=preview.videoHeight*scale;
    canvas.getContext('2d').drawImage(preview,0,0,canvas.width,canvas.height);
    canvas.toBlob(blob=>{
      if(done)return;
      if(!blob||blob.size>450000||socket.readyState!==1)return end();
      socket.send(blob);
      timer=setTimeout(()=>finish('The screen check timed out. '+retry),27000);
    },'image/jpeg',0.78);
  }
  socket.onmessage=({data})=>{
    if(done)return;
    clearTimeout(timer);
    if(data==='ready'){
      choose.disabled=false;status.textContent='Connected to Nora. Nothing is being shared.';
    }else if(live){
      status.textContent=data==='visible'?'Sharing live with Nora. Ask a question in Zoom.':'Nora couldn’t safely use this view. Choose a different page.';
      timer=setTimeout(frame,500);
    }
  };
  choose.onclick=async()=>{
    choose.disabled=true;
    try{
      stream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false,selfBrowserSurface:'exclude',monitorTypeSurfaces:'exclude'});
      if(done){stream.getTracks().forEach(t=>t.stop());return;}
      const track=stream.getVideoTracks()[0];
      track.onended=end;
      preview.srcObject=stream;
      await preview.play();
      if(done)return;
      preview.hidden=start.hidden=stop.hidden=false;
      choose.hidden=true;
      status.textContent='Local preview only. Check the window before sharing.';
      stop.textContent='Cancel';
    }catch{
      stream?.getTracks().forEach(t=>t.stop());
      if(!done){choose.disabled=false;status.textContent='No window selected. Nothing was sent.';}
    }
  };
  start.onclick=()=>{
    live=true;start.hidden=true;stop.textContent='Stop sharing';document.body.classList.add('live');
    status.textContent='Sharing with Nora. Checking the first view…';
    frame();
  };
})();
