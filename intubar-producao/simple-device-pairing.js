/* Separate device pairing for the continuous-recording mode. Host authenticated; QR guests use temporary capabilities only. */
'use strict';
const SIMPLE_ROLES=[['slides','Tablet','Tela auxiliar · slides'],['prompter','iPhone 1','Roteiro completo · aplicativo do teleprompter'],['remote','iPhone 2','Controle remoto']];
const simpleSecret=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
// 50-bit, single-use code for the read-only slide viewer; the QR uses the same underlying ticket.
function simpleSlideCode(){const a='0123456789ABCDEFGHJKMNPQRSTVWXYZ';return Array.from(crypto.getRandomValues(new Uint8Array(10)),b=>a[b&31]).join('')}
async function simpleSlideSecret(code){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('ctmed-slide-code-v1:'+code))),b=>b.toString(16).padStart(2,'0')).join('')}
const simpleRoleOK=r=>SIMPLE_ROLES.some(x=>x[0]===r);
const simpleTokenOK=t=>/^[0-9a-f]{64}$/.test(t||'');
const simpleRPC=async(fn,action,r,role='',token='',data={})=>get(await db.rpc(fn,{p_action:action,p_room:r,p_role:role,p_token:token,p_payload:data}));
const pairHost=(action,role='',token='',data={})=>simpleRPC('intubar_simple_host_v1',action,pairRoom,role,token,data);
const pairGuest=(action,r,role,token,data={})=>simpleRPC('intubar_simple_guest_v1',action,r,role,token,data);
let pairRoom=null,pairActive=false,pairBusy=false,pairTimer=null,pairEpoch=0,pairDevices=[],pairQrs=new Map(),pairAcks=new Map(),pairHandled=new Map(),pairError='',pairUntil=null,pairSlide=null,pairSlideKey='',pairSlideRefresh=0,pairSignBusy=false,pairWake=null,pairScriptError='';
const pairPrompter={paused:true,speed:32,reset:0};
let pairLegacySent='',pairLegacyBusy=false,pairLegacyRetry=0,pairLegacyWanted='';
async function pairLegacyRefresh(){
 if(!pairActive||!pairDevices.some(d=>d.role==='slides'&&d.claimed)||!pairSlide?.url)return;
 const key=pairSlideKey,rid=pairRoom,wanted=rid+'|'+key,src=pairSlide.url,asset=slides[index]?.asset;
 if(wanted!==pairLegacyWanted){pairLegacyWanted=wanted;pairLegacyRetry=0}
 if(pairLegacySent===wanted||pairLegacyBusy||now()<pairLegacyRetry)return;
 pairLegacyBusy=true;
 let objectUrl=null;
 try{
   // Use authenticated storage download when possible, avoiding cross-origin canvas restrictions.
   if(asset?.storage_path){const response=await db.storage.from('intubar-studio-private').download(asset.storage_path);if(!response.error&&response.data)objectUrl=URL.createObjectURL(response.data)}
   const image=await new Promise((resolve,reject)=>{const im=new Image(),t=setTimeout(()=>reject(Error('tempo de conversão excedido')),12000);im.crossOrigin='anonymous';im.onload=()=>{clearTimeout(t);resolve(im)};im.onerror=()=>{clearTimeout(t);reject(Error('imagem indisponível'))};im.src=objectUrl||src});
   if(!pairActive||pairRoom!==rid||pairSlideKey!==key)return;
   const canvas=document.createElement('canvas');let scale=Math.min(1,1440/Math.max(image.naturalWidth,image.naturalHeight)),jpeg='';
   for(let n=0;n<5;n++){canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);jpeg=canvas.toDataURL('image/jpeg',0.82);if(jpeg.length<=650000)break;scale*=0.78}
   if(!jpeg.startsWith('data:image/jpeg;base64,')||jpeg.length>650000)throw Error('imagem grande demais');
   if(!pairActive||pairRoom!==rid||pairSlideKey!==key)return;
   const result=get(await db.rpc('intubar_simple_put_legacy_slide_v1',{p_room:rid,p_key:key,p_jpeg:jpeg}));if(!result.ok)throw Error('sessão expirada');
   pairLegacySent=wanted;
 }catch(e){console.warn('Prévia JPEG do iPad: '+e.message);pairLegacyRetry=now()+8500}
 finally{if(objectUrl)URL.revokeObjectURL(objectUrl);pairLegacyBusy=false}
}
function pairSessionKey(){return 'ctmed-simple-pair-room:'+user.id+':'+lesson.id}
function pairTextKey(s){return s.id+':'+s.version+':'+(s.asset?.id||'none')}
async function pairWakeLock(){try{if(navigator.wakeLock&&!document.hidden&&(!pairWake||pairWake.released))pairWake=await navigator.wakeLock.request('screen')}catch{}}
function pairStatus(t,err=false){const n=$('pairStatus');if(n){n.textContent=t;n.classList.toggle('error',err)}}
function pairRefreshSlide(){
 if(!pairActive)return;
 const sc=slides[index];if(!sc)return;
 const key=pairTextKey(sc),changed=key!==pairSlideKey;
 if(changed){pairSlideKey=key;pairSlide=null;pairSlideRefresh=0;pairSignBusy=false}
 if(pairSignBusy||now()-pairSlideRefresh<85000)return;
 pairSignBusy=true;pairSlideRefresh=now();const a=sc.asset;
 (async()=>{let url=null;if(a){try{url=a.storage_path?get(await db.storage.from('intubar-studio-private').createSignedUrl(a.storage_path,180)).signedUrl:a.url;if(!url||!/^https:\/\//i.test(url)||!((a.mime_type||'').startsWith('image/')||/\.(png|jpe?g|webp)(\?|$)/i.test(url)))url=null}catch(e){console.warn('Slide auxiliar: prévia não disponível',e.message)}}
 if(key===pairSlideKey){pairSlide={url};pairSignBusy=false;if(a&&!url)pairSlideRefresh=now()-75000}
 })()
}
function pairState(){
 const s=slides[index],base={...state(),take_good:session?.current_outcome==='approved',scene_id:s?.id||null},p={...pairPrompter};const a=s?.asset;
 return {base,slides:{title:s?.title||'',subtitle:s?.subtitle||'',code:s?.code||'',url:pairSlide?.url||null,legacy_key:pairSlideKey,render_status:a?(a.approved?'Aprovado':'Candidato · revisão pendente'):'Sem render atual'},prompter:{title:s?.title||'',code:s?.code||'',narration:s?.narration||'',cue_start:'[CENA '+(index+1)+'/'+slides.length+' · '+(s?.code||'')+' — NÃO LER]',cue_end:index===slides.length-1?'[PAUSA · FIM DA AULA]':'[PAUSA · AVANCE O SLIDE]',scroll:p},remote:{title:s?.title||'',code:s?.code||'',scroll:p}}
}
function pairCommand(c){
 if(c.controller_id!==controllerId||c.version!==version)return false;
 if(['next','prev','repeat','good'].includes(c.cmd))return act(c.cmd);
 if(c.cmd==='prompter_toggle')pairPrompter.paused=!pairPrompter.paused;
 else if(c.cmd==='prompter_reset')pairPrompter.reset++;
 else if(c.cmd==='prompter_faster')pairPrompter.speed=Math.min(160,pairPrompter.speed+8);
 else if(c.cmd==='prompter_slower')pairPrompter.speed=Math.max(8,pairPrompter.speed-8);
 else return false;
 version++;return true
}
function simplePairSync(){if(pairActive){pairRefreshSlide();if(!pairBusy){clearTimeout(pairTimer);pairTimer=setTimeout(()=>pairTick(pairEpoch),0)}}}
async function pairTick(epoch){
 if(!pairActive||epoch!==pairEpoch||pairBusy)return;
 pairBusy=true;
 try{
   pairRefreshSlide();const acks=[...pairAcks].map(([id,ok])=>({id,ok}));const r=await pairHost('tick','','',{state:pairState(),acks});
   if(epoch!==pairEpoch)return;
   if(!r.ok){pairActive=false;pairError=r.error;pairDraw();return}
   pairUntil=r.expires_at;pairDevices=r.devices||[];pairError='';pairLegacyRefresh();acks.forEach(a=>pairAcks.delete(a.id));
   for(const c of r.commands||[]){if(!pairHandled.has(c.id)){let ok=false;try{ok=pairCommand(c)}catch(e){console.warn('Comando não aplicado',e.message)}pairHandled.set(c.id,ok)}pairAcks.set(c.id,pairHandled.get(c.id))}
   if(pairHandled.size>200)pairHandled.delete(pairHandled.keys().next().value);
   pairDraw()
 }catch(e){if(epoch===pairEpoch){pairError='Conexão temporariamente indisponível. A gravação local continua.';pairDraw()}}
 finally{pairBusy=false;if(pairActive&&epoch===pairEpoch)pairTimer=setTimeout(()=>pairTick(epoch),pairAcks.size?50:650)}
}
async function pairLoadQR(){if(window.qrcode)return;await new Promise((resolve,reject)=>{const s=el('script');s.src='https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';s.onload=()=>{for(const [role] of SIMPLE_ROLES){const area=$('pair-'+role)?.querySelector('.device-code');if(area)delete area.dataset.sig}resolve()};s.onerror=()=>reject(Error('Gerador de QR indisponível. Use o link individual.'));document.head.append(s)})}
function pairURL(role,code){const u=new URL(location.href);u.search='?view=device';u.hash=new URLSearchParams({room:pairRoom,role,code}).toString();return u.href}
async function pairSendScript(){
 const p={title:lesson.title,marked:scriptText(true),clean:scriptText(false),scene_count:slides.length,filename:slug(lesson.title)+'-teleprompter.txt'};
 const r=get(await db.rpc('intubar_simple_put_script_v1',{p_room:pairRoom,p_script:p}));if(!r.ok)throw Error(r.error);pairScriptError='';return r
}
async function pairIssue(role,replace=false){
 if(!pairActive)throw Error('Ative o pareamento primeiro.');
 const old=pairDevices.find(d=>d.role===role);if(replace&&old?.claimed&&!confirm('Gerar um novo QR revoga o acesso anterior deste dispositivo. Continuar?'))return;
 if(role==='prompter')await pairSendScript();const manual=role==='slides'?simpleSlideCode():null,code=manual?await simpleSlideSecret(manual):simpleSecret(),r=await pairHost('issue',role,code);if(!r.ok)throw Error(r.error);pairQrs.set(role,{url:pairURL(role,code),expires:r.expires_at,manual});pairDevices=pairDevices.filter(d=>d.role!==role);pairDraw();simplePairSync()
}
async function pairEnable(generate=true){
 if(pairActive)return;let existing;try{existing=sessionStorage.getItem(pairSessionKey())}catch{}
 pairRoom=uuid.test(existing||'')?existing:crypto.randomUUID();
 let r=await pairHost('open');if(!r.ok){pairRoom=crypto.randomUUID();r=await pairHost('open')}if(!r.ok)throw Error(r.error);
 try{sessionStorage.setItem(pairSessionKey(),pairRoom)}catch{}
 pairActive=true;pairUntil=r.expires_at;pairEpoch++;pairError='';pairDraw();simplePairSync();pairWakeLock();
 if(generate){try{await pairLoadQR()}catch(e){pairStatus(e.message,true)}for(const [role] of SIMPLE_ROLES){try{await pairIssue(role)}catch(e){if(role==='prompter')pairScriptError='Roteiro não enviado. Gere novamente o QR do iPhone 1: '+e.message;else pairError=e.message;pairDraw()}}}else{try{await pairSendScript()}catch(e){pairScriptError='Roteiro não enviado. Gere novamente o QR do iPhone 1: '+e.message;pairDraw()}}
}
async function pairClose(){if(!pairActive||!confirm('Desconectar os três dispositivos? A gravação e suas marcações não serão interrompidas.'))return;const r=await pairHost('close');if(!r.ok)throw Error(r.error);pairActive=false;pairEpoch++;clearTimeout(pairTimer);pairQrs.clear();pairDevices=[];pairScriptError='';pairAcks.clear();pairHandled.clear();try{sessionStorage.removeItem(pairSessionKey())}catch{};pairDraw()}
function pairDraw(){
 const wrap=$('pairCards');if(!wrap)return;
 const active=$('pairEnable'),close=$('pairClose');active.disabled=pairActive;close.disabled=!pairActive;
 pairStatus(pairScriptError||pairError||(pairActive?'Pareamento ativo · expira '+new Date(pairUntil).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})+' · mantenha esta janela visível':'Ative os QR Codes para conectar os três aparelhos sem login.'),!!(pairError||pairScriptError));
 for(const [role] of SIMPLE_ROLES){
   const card=$('pair-'+role);if(!card)continue;const d=pairDevices.find(x=>x.role===role),qr=pairQrs.get(role),qrValid=qr&&Date.parse(qr.expires)>now()&&!d?.claimed;
   const status=card.querySelector('.device-status'),area=card.querySelector('.device-code'),generate=card.querySelector('.device-generate'),revoke=card.querySelector('.device-revoke');
   status.textContent=d?.online?'● Conectado':d?.claimed?'Conectado anteriormente · aguardando rede':qrValid?(role==='slides'?'QR ou código manual':'Escaneie com a câmera'):'Aguardando pareamento';
   status.className='device-status '+(d?.online?'ok':'');
   generate.disabled=!pairActive;generate.textContent=role==='slides'?(d?.claimed?'Novo código / substituir':qrValid?'Renovar código':'Gerar código'):(d?.claimed?'Novo QR / substituir':qrValid?'Renovar QR':'Gerar QR');
   revoke.disabled=!pairActive||(!d&&!qrValid);
   const sig=qrValid?qr.url:(d?.claimed?'claimed':'none');
   if(area.dataset.sig!==sig){area.dataset.sig=sig;area.replaceChildren();if(qrValid){
     if(role==='slides'&&qr.manual){const box=el('div',null,'manual-pair');box.append(el('strong','iPad antigo? Digite:'),el('a','studio.ctmedacademy.com.br/ipad/'));box.lastChild.href='/ipad/';box.lastChild.target='_blank';box.lastChild.rel='noopener';box.append(el('div',qr.manual.slice(0,5)+'-'+qr.manual.slice(5),'manual-pin'),el('small','Código de uso único · 5 minutos'));area.append(box)}
     if(window.qrcode){const q=window.qrcode(0,'M');q.addData(qr.url);q.make();const qrbox=el('div',null,'qr-box');qrbox.innerHTML=q.createSvgTag({cellSize:5,margin:4,scalable:true});area.append(qrbox)}
     else area.append(el('p','QR indisponível. Copie o link individual.','muted'));
     button(area,'Copiar link',()=>copyText(qr.url));area.append(el('small','QR válido por 5 minutos e de uso único.'));
   }else area.append(el('p',d?.claimed?'Este dispositivo já foi pareado.':'QR ainda não gerado.','muted'))}
 }
}
function simplePairInit(){
 const root=$('pairingPanel');if(!root)return;
 root.innerHTML='<h2>Conectar dispositivos</h2><p class="muted">Leia cada QR Code com a câmera do aparelho. No iPad antigo, use o endereço curto e o código manual exibidos no cartão Tablet. O iPhone 1 recebe o roteiro completo para copiar ou importar no aplicativo do teleprompter. Tablet e iPhone 2 mantêm o Studio aberto. Login somente no Mac.</p><div class="actions"><button id="pairEnable" class="primary">Ativar QR Codes e código do iPad</button><button id="pairClose" class="negative" disabled>Desconectar todos</button></div><p id="pairStatus" class="muted" role="status"></p><div class="device-grid" id="pairCards"></div><p class="muted"><kbd>→</kbd> próximo · <kbd>←</kbd> anterior · <kbd>R</kbd> repetir · <kbd>G</kbd> take bom. O teclado do Mac também continua funcionando.</p>';
 for(const [role,name,desc] of SIMPLE_ROLES){const card=el('div',null,'device-card');card.id='pair-'+role;add(card,el('h3',name),el('small',desc),el('p','Aguardando','device-status'),el('div',null,'device-code'));const controls=el('div',null,'actions');button(controls,'Gerar QR',async()=>{try{await pairLoadQR()}catch{}await pairIssue(role,true)},'device-generate');button(controls,'Revogar',async()=>{if(!confirm('Desconectar este aparelho?'))return;const r=await pairHost('revoke',role);if(!r.ok)throw Error(r.error);pairQrs.delete(role);pairDevices=pairDevices.filter(x=>x.role!==role);pairDraw()},'device-revoke negative');card.append(controls);$('pairCards').append(card)}
 $('pairEnable').onclick=async()=>{try{await pairEnable(true)}catch(e){pairStatus(e.message,true)}};$('pairClose').onclick=async()=>{try{await pairClose()}catch(e){pairStatus(e.message,true)}};
 pairDraw();try{if(uuid.test(sessionStorage.getItem(pairSessionKey())||''))pairEnable(false).catch(e=>pairStatus(e.message,true))}catch{}
 addEventListener('visibilitychange',()=>{if(!document.hidden&&pairActive){pairWakeLock();simplePairSync()}})
}

/* No authenticated user is needed in any of the three device pages. */
let guestFullScript=null,guestScriptLoading=false,guestBase=null,guestContent=null,guestOnline=false,guestPending=null,guestStopped=false,guestRole='',guestRoom='',guestToken='',guestLast=0,guestSceneKey='',guestImageKey='',guestScrollKey='',guestFont=42,guestMirror=true,guestLastFrame=0,guestY=0;
function guestMessage(t,err=false){const n=$('guestMessage');if(n){n.textContent=t;n.classList.toggle('error',err)}}
function guestStatus(){const n=$('guestStatus');if(n){n.textContent=guestOnline?'● Mac conectado':'● Mac desconectado · aguardando';n.classList.toggle('online',guestOnline)}}
function guestWake(){pairWakeLock()}
function guestFullscreen(){guestWake();if(document.fullscreenElement)document.exitFullscreen?.();else document.documentElement.requestFullscreen?.().catch(()=>{})}
function guestBuild(role){
 document.body.classList.add('guest','guest-'+role);$('top').classList.add('hide');app.className='guest-app';
 if(role==='slides'){
   app.innerHTML='<div class="guest-head"><div><strong id="guestTitle">Slides</strong><small id="guestPosition"></small></div><div class="actions"><span id="guestStatus"></span><button id="guestFull">Tela cheia</button></div></div><p id="guestMessage" class="guest-message"></p><div class="guest-slide" id="guestSlide"><p>Aguardando slide do Mac…</p></div><div id="guestSlideStatus" class="guest-foot"></div>';
   $('guestFull').onclick=guestFullscreen;
 }else if(role==='prompter'){
   app.innerHTML='<div class="guest-head"><div><strong>Roteiro do teleprompter</strong><small id="guestPosition"></small></div><span id="guestStatus"></span></div><p id="guestMessage" class="guest-message"></p><section id="guestTransfer" class="guest-transfer"><div class="transfer-intro"><h1 id="guestScriptTitle">Preparando roteiro…</h1><p id="guestScriptInfo" class="muted">Recebendo a fala completa da aula, com as marcações de cena.</p></div><label for="guestFormat">Formato do roteiro</label><select class="select" id="guestFormat"><option value="marked">Com marcações de troca de slide</option><option value="clean">Somente o texto da fala</option></select><div class="transfer-actions"><button id="guestCopy" class="primary" disabled>Copiar roteiro completo</button><button id="guestShare" disabled>Compartilhar TXT</button><button id="guestDownload" disabled>Baixar TXT</button></div><p class="muted">Copie o roteiro, abra o aplicativo do seu teleprompter e cole no campo de texto. Use o controle físico do aplicativo para a rolagem. Nas marcas de troca, avance o slide pelo iPhone 2.</p><label for="guestScriptPreview">Roteiro completo</label><textarea id="guestScriptPreview" readonly aria-label="Roteiro completo"></textarea><div class="actions"><button id="guestRefreshScript">Atualizar roteiro do Mac</button><button id="guestUseWeb">Usar teleprompter no navegador</button></div></section><section id="guestWebPrompt" class="guest-web-prompt hide"><div id="guestScroll" class="guest-scroll"><div id="guestScript" class="guest-script"><p id="guestCueStart" class="guest-cue"></p><div id="guestNarration">Aguardando texto do Mac…</div><p id="guestCueEnd" class="guest-cue"></p></div></div><div class="guest-prompter-bar"><button id="guestReturnTransfer">Voltar ao roteiro</button><button id="guestMirror">Espelho ✓</button><button id="guestFontDown">A−</button><button id="guestFontUp">A+</button><button id="guestFull">Tela cheia</button><span id="guestScrollStatus"></span></div></section>';
   const script=$('guestScript');script.style.transform='scaleX(-1)';script.style.fontSize=guestFont+'px';
   $('guestFormat').onchange=guestScriptPaint;
   $('guestCopy').onclick=guestCopyFull;
   $('guestShare').onclick=guestShareFull;
   $('guestDownload').onclick=guestDownloadFull;
   $('guestRefreshScript').onclick=guestLoadFullScript;
   $('guestUseWeb').onclick=()=>{$('guestTransfer').classList.add('hide');$('guestWebPrompt').classList.remove('hide');guestY=0;$('guestScroll').scrollTop=0;guestWake()};
   $('guestReturnTransfer').onclick=()=>{$('guestWebPrompt').classList.add('hide');$('guestTransfer').classList.remove('hide')};
   $('guestMirror').onclick=()=>{guestMirror=!guestMirror;script.style.transform=guestMirror?'scaleX(-1)':'none';$('guestMirror').textContent=guestMirror?'Espelho ✓':'Espelho';guestWake()};
   $('guestFontDown').onclick=()=>{guestFont=Math.max(22,guestFont-4);script.style.fontSize=guestFont+'px';guestWake()};
   $('guestFontUp').onclick=()=>{guestFont=Math.min(100,guestFont+4);script.style.fontSize=guestFont+'px';guestWake()};
   $('guestFull').onclick=guestFullscreen;
   const pane=$('guestScroll');pane.addEventListener('scroll',()=>{if(!guestOnline||guestContent?.scroll?.paused)guestY=pane.scrollTop},{passive:true});
   function frame(t){const sc=guestContent?.scroll;if(!$('guestWebPrompt').classList.contains('hide')&&guestOnline&&sc&&!sc.paused&&guestLastFrame){const dt=Math.min(100,t-guestLastFrame)/1000;guestY=Math.min(pane.scrollHeight-pane.clientHeight,Math.max(0,guestY+sc.speed*dt));pane.scrollTop=guestY}guestLastFrame=t;requestAnimationFrame(frame)}requestAnimationFrame(frame)
 }else{
   app.innerHTML='<div class="guest-remote-wrap"><div class="panel"><div class="inline"><h1 style="margin:0">Controle remoto</h1><span id="guestStatus"></span></div><p id="guestMessage" class="guest-message"></p><div class="guest-clock" id="guestClock">00:00:00</div><strong id="guestPosition">Aguardando Mac…</strong><p id="guestTitle"></p><p id="guestAttempt" class="muted"></p></div><div class="panel"><h2>Slides e takes</h2><div class="controls"><button data-cmd="prev">← Anterior</button><button data-cmd="next" class="primary">Próximo →</button><button data-cmd="repeat" class="negative">↻ Repetir / erro</button><button data-cmd="good" class="positive">✓ Take bom</button></div></div><details class="panel"><summary>Teleprompter no navegador (opcional)</summary><p class="muted">Estes comandos não controlam o aplicativo externo. Use o controle físico do teleprompter para o app.</p><div class="controls"><button data-cmd="prompter_toggle" class="primary">▶ Rolar</button><button data-cmd="prompter_reset">↻ Reiniciar texto</button><button data-cmd="prompter_slower">− Velocidade</button><button data-cmd="prompter_faster">+ Velocidade</button></div><p id="guestScrollStatus" class="muted"></p></details><button id="guestWake">Manter tela ligada</button><p class="muted">A câmera é iniciada e encerrada no Mac. Os comandos são confirmados pelo Studio.</p></div>';
   for(const b of app.querySelectorAll('[data-cmd]'))b.onclick=()=>guestSend(b.dataset.cmd);
   $('guestWake').onclick=guestWake;setInterval(()=>{if(guestBase)$('guestClock').textContent=clock(guestBase.started_at_ms?(guestBase.ended_at_ms||now())-guestBase.started_at_ms:0)},250)
 }
 guestStatus();guestDraw();guestWake();addEventListener('visibilitychange',()=>{if(!document.hidden)guestWake()})
}
function guestScriptSelected(){return guestFullScript?guestFullScript[$('guestFormat')?.value==='clean'?'clean':'marked']||'':''}
function guestScriptFilename(){return $('guestFormat')?.value==='clean'?slug(guestFullScript?.title)+'-fala-integral.txt':guestFullScript?.filename||slug(guestFullScript?.title)+'-teleprompter.txt'}
function guestScriptPaint(){
 if(!$('guestScriptPreview'))return;const text=guestScriptSelected(),ready=!!text;
 $('guestScriptTitle').textContent=guestFullScript?.title||'Preparando roteiro…';
 $('guestScriptInfo').textContent=guestFullScript?guestFullScript.scene_count+' cenas · '+text.trim().split(/\s+/).filter(Boolean).length+' palavras · pronto para importar':'Recebendo o roteiro da aula.';
 $('guestScriptPreview').value=text;for(const id of ['guestCopy','guestShare','guestDownload'])$(id).disabled=!ready;
}
async function guestLoadFullScript(){
 if(guestScriptLoading||guestRole!=='prompter')return;guestScriptLoading=true;const b=$('guestRefreshScript');if(b)b.disabled=true;
 try{const r=get(await db.rpc('intubar_simple_get_script_v1',{p_room:guestRoom,p_token:guestToken}));if(!r.ok)throw Error(r.error);guestFullScript=r.script;guestScriptPaint();guestMessage('Roteiro completo recebido. Você já pode copiar ou importar.')}
 catch(e){guestMessage(e.message+' · Toque em Atualizar roteiro para tentar novamente.',true)}
 finally{guestScriptLoading=false;if(b)b.disabled=false}
}
async function guestCopyFull(){
 const t=guestScriptSelected();if(!t)return;
 try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(t);guestMessage('Roteiro copiado. Abra o aplicativo do teleprompter e cole o texto.');return}}catch{}
 const a=$('guestScriptPreview');a.focus();a.select();a.setSelectionRange(0,t.length);
 try{if(document.execCommand('copy')){guestMessage('Roteiro copiado. Abra o aplicativo e cole.');return}}catch{}
 guestMessage('Texto selecionado. Use o comando Copiar do iPhone e cole no aplicativo.')
}
function guestDownloadFull(){const t=guestScriptSelected();if(!t)return;exportFile(guestScriptFilename(),t);guestMessage('Arquivo TXT preparado. Abra no aplicativo ou em Arquivos.')}
async function guestShareFull(){
 const t=guestScriptSelected();if(!t)return;const filename=guestScriptFilename(),file=new File([t],filename,{type:'text/plain'});
 try{if(navigator.share&&navigator.canShare?.({files:[file]})){await navigator.share({files:[file],title:guestFullScript.title});guestMessage('Compartilhamento concluído.');return}if(navigator.share){await navigator.share({title:guestFullScript.title,text:t});guestMessage('Compartilhamento concluído.');return}}catch(e){if(e.name==='AbortError')return}
 guestDownloadFull()
}
function guestDraw(){
 guestStatus();const b=guestBase,c=guestContent;
 if(!b||!c){if(guestRole==='remote')for(const x of app.querySelectorAll('[data-cmd]'))x.disabled=true;return}
 const pos=$('guestPosition');if(pos)pos.textContent='Cena '+(b.index+1)+' de '+b.count+' · '+(c.code||'');
 const title=$('guestTitle');if(title)title.textContent=c.title||'';
 if(guestRole==='slides'){
   const s=$('guestSlide'),key=(b.scene_id||'')+'|'+(c.url||'');
   if(key!==guestImageKey){guestImageKey=key;s.replaceChildren();const placeholder=el('div',null,'placeholder');add(placeholder,el('h1',c.title),el('p',c.subtitle),el('p',c.url?'Carregando…':'Sem prévia atual.','muted'));s.append(placeholder);
   if(c.url&&/^https:\/\//i.test(c.url)){const img=el('img');img.alt=c.title;img.onload=()=>{if(guestImageKey===key)s.replaceChildren(img)};img.onerror=()=>{if(guestImageKey===key)placeholder.append(el('p','Não foi possível carregar a prévia.','warning'))};img.src=c.url}}
   $('guestSlideStatus').textContent=c.render_status||''
 }else if(guestRole==='prompter'){
   const key=[b.scene_id,b.attempt,c.scroll?.reset].join('|');if(key!==guestScrollKey){guestScrollKey=key;$('guestCueStart').textContent=c.cue_start;$('guestNarration').textContent=c.narration;$('guestCueEnd').textContent=c.cue_end;guestY=0;$('guestScroll').scrollTop=0}
   $('guestScrollStatus').textContent=(c.scroll?.paused?'Pausado':'Rolando')+' · '+(c.scroll?.speed||0)+' px/s'
 }else{
   $('guestAttempt').textContent=b.phase==='recording'?'● MARCAÇÃO ATIVA · tentativa '+b.attempt+(b.take_good?' · take bom ✓':''):'Preparação · sem marcação ativa';
   $('guestScrollStatus').textContent=(c.scroll?.paused?'Pausado':'Rolando')+' · '+(c.scroll?.speed||0)+' px/s';
   const rec=b.phase==='recording';for(const x of app.querySelectorAll('[data-cmd]')){const cmd=x.dataset.cmd;x.disabled=!guestOnline||!!guestPending||(cmd==='prev'&&b.index===0)||(cmd==='next'&&b.index>=b.count-1)||(cmd==='repeat'&&!rec)||(cmd==='good'&&(!rec||b.take_good));if(cmd==='prompter_toggle')x.textContent=c.scroll?.paused?'▶ Rolar':'⏸ Pausar'}
 }
}
async function guestSend(cmd){
 if(guestPending||!guestOnline||!guestBase)return;
 const id=crypto.randomUUID();guestPending={id,at:now()};guestMessage('Enviando comando…');guestDraw();guestWake();
 try{const r=await pairGuest('command',guestRoom,guestRole,guestToken,{id,cmd,controller_id:guestBase.controller_id,version:guestBase.version});if(!r.ok&&guestPending?.id===id){guestPending=null;guestMessage(r.error,true);guestDraw()}}catch(e){guestMessage('Sem confirmação. Aguarde a resposta do Mac antes de repetir.',true)}
}
async function guestPoll(){
 if(guestStopped)return;
 try{const r=await pairGuest('poll',guestRoom,guestRole,guestToken,guestPending?{command_id:guestPending.id}:{});
   if(!r.ok){guestStopped=true;guestOnline=false;guestBase=null;guestContent=null;app.replaceChildren(el('div','Pareamento encerrado','guest-ended'),el('p',r.error),el('p','Leia um novo QR Code no Mac.'));return}
   guestOnline=!!r.online;guestLast=now();if(r.state?.base&&r.state?.content){guestBase=r.state.base;guestContent=r.state.content}
   if(guestPending&&r.ack?.id===guestPending.id&&typeof r.ack.result==='boolean'){guestMessage(r.ack.result?'Comando confirmado.':'Comando não aplicado; confira a cena e tente novamente.',!r.ack.result);guestPending=null}
   if(guestPending&&now()-guestPending.at>18000){guestPending=null;guestMessage('Sem confirmação. Confira a cena antes de repetir.',true)}
   guestDraw()
 }catch(e){guestOnline=false;guestStatus();guestDraw()}
 finally{if(!guestStopped)setTimeout(guestPoll,guestPending?350:700)}
}
async function simpleGuestBoot(){
 const h=new URLSearchParams(location.hash.slice(1));guestRoom=h.get('room');guestRole=h.get('role');const code=h.get('code');
 if(!uuid.test(guestRoom||'')||!simpleRoleOK(guestRole))throw Error('QR inválido. Abra um QR Code gerado pelo Studio.');
 const k='ctmed-simple-device:'+guestRoom+':'+guestRole;let saved={};try{saved=JSON.parse(sessionStorage.getItem(k)||'{}');guestToken=saved.token||''}catch{}
 if(code){if(!simpleTokenOK(code))throw Error('QR inválido. Gere outro no Mac.');const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code))),b=>b.toString(16).padStart(2,'0')).join('');if(saved.fingerprint!==fingerprint||!simpleTokenOK(guestToken))guestToken=simpleSecret();try{sessionStorage.setItem(k,JSON.stringify({token:guestToken,fingerprint}))}catch{}
   const r=await pairGuest('claim',guestRoom,guestRole,guestToken,{code});if(!r.ok)throw Error(r.error);const u=new URL(location.href);u.hash=new URLSearchParams({room:guestRoom,role:guestRole}).toString();history.replaceState(null,'',u.href)
 }else if(!simpleTokenOK(guestToken))throw Error('Leia um novo QR Code no Mac.');
 guestBuild(guestRole);if(guestRole==='prompter')guestLoadFullScript();guestPoll()
}
