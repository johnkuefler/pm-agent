'use strict';

// Runs once per movie in an isolated process. All layout lives on a
// 1920 by 1080 design grid, including the cursor and caption safe area.
const {createCanvas,loadImage,Path2D}=require('@napi-rs/canvas')
const fs=require('node:fs'),{spawn}=require('node:child_process'),{once}=require('node:events')
const {kind,title,headings,markers,clips,chapters,captions,level,workspace,examples}=JSON.parse(fs.readFileSync('frames.json','utf8'))
const fontSpec=(size,font)=>({Black:900,Bold:700,Med:600,Reg:400}[font]||400)+' '+size+'px "Lato", "Segoe UI", sans-serif'
const W=1920,H=1080,pi=Math.PI,canvas=createCanvas(1280,720)
let g=canvas.getContext('2d'), t=0, n=0
const ink='#10172a',nav='#141a37',dim='#64708a',light='#eff2fb',hair='#e0e5f0',tw='#425be6',blue='#3e57da',sea='#71edcf',gold='#ffcb68',paper='#fff',smoke='#f7f9fd',violet='#b3bdfa',teal='#087862'
const cl=x=>Math.min(1,Math.max(0,x)),ease=x=>cl(x)**2*(3-2*cl(x)),s=Math.sin,c=Math.cos,lerp=(a,b,p)=>a+(b-a)*p
function group(fn){g.save();fn();g.restore()}
function move(x,y,fn,k=1,r=0){group(()=>{g.translate(x,y);g.rotate(r);g.scale(k,k);fn()})}
function alpha(op,fn){if(op>0)group(()=>{g.globalAlpha*=cl(op);fn()})}
function shade(blur,dy,fn,col='#08153725'){group(()=>{g.shadowColor=col;g.shadowBlur=blur;g.shadowOffsetY=dy;fn()})}
function rect(x,y,w,h,r,col,stroke,d=1){g.beginPath();g.roundRect(x,y,w,h,r);if(col){g.fillStyle=col;g.fill()}if(stroke){g.strokeStyle=stroke;g.lineWidth=d;g.stroke()}}
function line(x,y,X,Y,col,w=1){g.beginPath();g.moveTo(x,y);g.lineTo(X,Y);g.strokeStyle=col;g.lineWidth=w;g.stroke()}
function dot(x,y,r,col,b,d=1){g.beginPath();g.arc(x,y,r,0,pi*2);if(col){g.fillStyle=col;g.fill()}if(b){g.strokeStyle=b;g.lineWidth=d;g.stroke()}}
function text(str,x,y,size=24,font='Reg',color=ink,align='left',max=1880){g.font=fontSpec(size,font);g.textBaseline='middle';g.fillStyle=color;g.textAlign=align;g.fillText(str,x,y,max)}
function width(str,size,font){g.font=fontSpec(size,font);return g.measureText(str).width}
function grad(x,y,x2,y2,...cols){let a=g.createLinearGradient(x,y,x2,y2);cols.forEach((v,i)=>a.addColorStop(i/(cols.length-1),v));return a}
function path(str,col,stroke,w=2){let p=new Path2D(str);if(col){g.fillStyle=col;g.fill(p)}if(stroke){g.strokeStyle=stroke;g.lineWidth=w;g.stroke(p)}}
const icons={
repeat:'M19 9V8a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4M15 6l4 4 4-4M5 15v1a4 4 0 0 0 4 4h7a4 4 0 0 0 4-4M1 18l4-4 4 4',
check:'M4.5 12.5l5 5L20 6.5',x:'M5 5l14 14M5 19L19 5',down:'M5 9l7 7 7-7',up:'M5 15l7-7 7 7',right:'M9 5l7 7-7 7',left:'M15 5l-7 7 7 7',
plus:'M3 12h18M12 3v18',clock:'M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M12 6v6l4 2',timer:'M6 4L19 12L6 20Z',
hourglass:'M5 3h14Q19 9 12 12Q19 15 19 21H5Q5 15 12 12Q5 9 5 3Z',
bell:'M4 17q3-3 2-8a6 6 0 0 1 12 0q-1 5 2 8ZM10 20q2 3 4 0M12 3V1',
eye:'M1 12C7 2 17 2 23 12C17 22 7 22 1 12ZM16 12a4 4 0 1 0-8 0a4 4 0 1 0 8 0',
mail:'M3 4h18v16H3ZM3 5l9 8 9-8',expand:'M13 3h8v8M21 3L3 21M3 13v8h8',
link:'M9 8l4-4a5 5 0 0 1 7 7l-4 4M15 16l-4 4a5 5 0 0 1-7-7l4-4M8 16l8-8',
calendar:'M4 5H20Q22 5 22 7V20Q22 22 20 22H4Q2 22 2 20V7Q2 5 4 5ZM2 10h20M7 2v5M17 2v5',
flag:'M4 22V3q4-3 8 0t8 0v11q-4 3-8 0t-8 0',
list:'M3 6h1M3 12h1M3 18h1M9 6h12M9 12h12M9 18h12',
board:'M2 4h8v16H2zM14 4h8v16h-8z',
search:'M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0M15 15l6 6',
filter:'M2 5h20M6 12h12M9 19h6',
globe:'M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20q9-10 0-20',
info:'M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M12 11v6M12 7v.2'
}
function icon(key,x,y,z=24,col=ink,w=1.8){move(x,y,()=>{g.translate(-12,-12);path(icons[key],key==='flag'?col:null,col,w)},z/24)}
function dots(x,y,col=dim){for(let j=-1;j<=1;j++)dot(x,y+7*j,2.1,col)}
function scaleIn(a,d=.3){return ease((t-a)/d)}
function stepper(arr,time=t){let i=0;while(i<arr.length-1&&arr[i+1][0]<=time)i++;const from=arr[i],to=arr[i+1];if(!to)return from.slice(1);return from.slice(1).map((a,j)=>lerp(a,to[j+1],ease((time-from[0])/(to[0]-from[0]))))}
function highlight(x,y,w,h,start,end,r=12){
const b=scaleIn(start,.23)-scaleIn(end-.24,.24);if(b<.001)return
alpha(b,()=>{rect(x-4,y-4,w+8,h+8,r+4,'#f8bc2320','#ffb92455',10);rect(x,y,w,h,r,null,'#eb9400',3.3)})}
function tooltip(x,y,str,size=21){let w=width(str,size,'Med')+36;shade(14,4,()=>rect(x-w/2,y,w,47,10,'#101629'));text(str,x,y+23,size,'Med',paper,'center')}
function outline(x,y,active=false,done=false){
dot(x,y,16,done?'#10a87c':paper,done?'#10a87c':active?tw:'#c4cce2',2)
icon('check',x,y,22,done?paper:active?tw:'#a4afc8',2.2)}
function initials(x,y,person='AM',size=18){dot(x,y,size,'#e2d8f9');text(person,x,y-1,size*.84,'Bold','#6648a1','center')}
const clicks=[12.38,24.53,27.26,30.06,35.95,37.02,38.64,43.42,50.53,56.74];
function pointer(x,y){
 const d=(kind==='teamwork'?clicks:[]).map(a=>t-a).filter(a=>a>=0&&a<.62).at(-1)
 if(d!=null)alpha(1-d/.62,()=>dot(x,y,16+ease(d/.62)*32,'#f6a11c40','#f39b01',4))
 dot(x,y,24,'#ffbb1838')
 move(x,y,()=>shade(5,3,()=>path('M0 0L5 35L13 26L21 42L28 38L20 23L34 22Z','#10152e',paper,2.6),'#03122d68'),d!=null?1-.18*s(pi*cl(d/.24)):1,-.12)
}
function drawList(){
rect(0,0,1600,768,0,paper)
rect(0,0,1600,90,0,'#fafbfe');line(0,90,1600,90,hair)
rect(40,20,52,52,13,'#e3e8fe');icon('globe',66,46,31,blue)
text('Website launch',112,44,34,'Bold');icon('down',381,46,21,dim)
let tabs=[['Overview',45],['List',217],['Table',337],['Board',469],['Files',613],['Time',720]]
for(const [tab,x] of tabs)text(tab,x,132,24,'Med',tab==='List'?blue:dim)
line(0,172,1600,172,hair);line(196,170,281,170,tw,5)
rect(1336,24,208,48,23,tw);icon('plus',1368,48,22,paper);text('Add task',1396,47,22,'Med',paper);icon('down',1511,49,21,paper)
icon('list',55,223,25,dim);text('Task lists',86,222,22,'Med',dim);icon('down',194,224,17,dim)
icon('search',1280,223,22,dim);icon('filter',1337,223,23,dim);text('Filters',1360,222,22,'Med',dim)
rect(39,276,1522,427,16,paper,hair,1.6);rect(40,277,1520,83,14,'#f6f8fc')
icon('down',74,318,25);dot(115,318,8,'#2db6aa');text('Launch week',142,316,28,'Bold')
text('Assigned to',775,316,21,'Med',dim);text('Dates',1010,316,21,'Med',dim);text('Priority',1300,316,21,'Med',dim)
const complete=t>56.74, advanced=t>57.48
let rows=[['Check the contact form','AM',advanced?'Tue, 5 Jan':'Mon, 4 Jan','High'],['Review the launch checklist','JO','Mon, 4 Jan','Normal'],['Share the first traffic report','AM','Fri, 8 Jan','Normal']]
rows.forEach(([task,person,date,priority],j)=>{
 const y=406+j*89
 if(!j && (t>9.45&&t<12.5||t>52))rect(42,y-43,1516,86,0,advanced?'#e4fcf2':'#f1f4ff')
 line(40,y+44,1560,y+44,hair)
 outline(92,y,j===0&&t>55&&t<56.76,!j&&complete&&!advanced)
 text(task,137,y-2,26,!j?'Med':'Reg',j===0&&complete&&!advanced?dim:ink)
 if(!j&&complete&&!advanced)line(135,y,407,y,dim,2)
 initials(806,y,person,21)
 text(date,1010,y-1,24,'Med',!j&&advanced?teal:dim)
 if(!j&&t>43)icon('repeat',1162,y,24,tw)
 icon('flag',1314,y,23,j===0?'#d2364e':'#a7b1c8')
 text(priority,1340,y,22,'Reg');dots(1526,y)
})
icon('plus',92,630,24,tw);text('Add a task',133,628,23,'Med',tw)
highlight(123,371,316,68,9.6,12.52);highlight(989,372,228,68,51.62,54.15)
highlight(59,373,66,66,54.9,56.97,32);highlight(987,371,238,69,57.5,61.5)
if(advanced){rect(444,384,215,44,22,'#c6f3e4');icon('check',468,406,19,teal,2.7);text('Next task created',489,405,18,'Bold',teal)}
}
function panel(){
rect(0,0,1600,768,0,paper)
icon('clock',59,47,30,tw);text('Log time',85,45,26,'Med',tw);icon('timer',260,47,25,tw);text('Start timer',283,45,26,'Med',tw)
icon('clock',784,47,24);text('0h',806,46,22,'Med');text('/',857,46,22,'Med',dim);icon('hourglass',890,47,23);text('15m',910,46,22,'Med')
const hover=t>=22.75&&t<50.55
if(hover)dot(1176,47,31,'#eaf0ff')
for(const [key,x] of [['link',1016],['bell',1096],['repeat',1176],['eye',1256],['mail',1336],['expand',1416],['x',1552]])icon(key,x,47,31,key==='repeat'&&hover?tw:ink,1.85)
dots(1486,47,ink);line(0,95,1600,95,hair,1.5)
text('Website launch   /   Launch week',56,144,24,'Reg',dim)
outline(79,224);initials(150,224,'AM',24);text('Check the contact form',191,222,41,'Bold')
text('Send a test inquiry and confirm it arrives in the inbox.',128,312,26,'Reg',dim)
for(const [label,x] of [['Assigned to',62],['Dates',552],['Priority',1050]])text(label,x,415,27,'Med')
initials(87,477,'AM',24);text('Alex Morgan',128,476,26,'Reg')
icon('calendar',569,477,27,dim);text('Mon, 4 Jan',597,476,27,'Med',dim)
if(t>=43.42)icon('repeat',766,478,27,tw)
icon('flag',1067,477,26,'#d52f47');text('High',1098,475,26,'Med')
line(51,552,1540,552,hair)
text('Comments',62,607,24,'Med',tw);text('Subtasks',250,607,24,'Med',dim);text('Files',409,607,24,'Med',dim);text('History',523,607,24,'Med',dim)
line(62,638,188,638,tw,4);line(51,640,1540,640,hair)
initials(86,701,'AM',21);rect(130,668,1220,66,13,paper,hair,1.8);text('Write a comment…',158,699,22,'Reg','#8992aa')
highlight(526,372,271,146,13.03,20.91)
highlight(1142,13,68,68,21.92,24.69,32)
if(t>=22.85&&t<24.53)tooltip(1176,88,'Set to repeat')
if(t>=24.53&&t<43.42)repeatMenu()
if(t>=45.45&&t<50.01)verify()
}
function repeatMenu(){
const daily=t>=30.06,ends=t>=35.95,date=t>=38.64,open=t>=27.26&&!daily;
const box=(x,y,w,h)=>shade(22,8,()=>rect(x,y,w,h,15,paper,hair,1.5))
box(873,92,606,daily?571:303)
text('Repeat task',906,146,27,'Bold')
rect(906,193,542,74,14,paper,open?tw:'#a8b4d3',2)
rect(924,176,238,27,3,paper);text('Does this task repeat? *',933,189,20,'Reg',dim)
text(daily?'Daily':'Does not repeat',930,227,28,'Reg')
icon(open?'up':'down',1409,230,25,dim,2)
highlight(897,164,560,113,25.74,27.5)
const btnY=daily?601:329
text('Cancel',928,btnY-1,25,'Med')
rect(1296,btnY-33,150,66,33,daily?tw:'#cbd2f7');text('Apply',1371,btnY-2,26,'Med',paper,'center')
if(open){
 box(905,270,552,464)
 const labels=['Does not repeat','Daily','Every weekday (Mon-Fri)','On selected days','Weekly','Every X days','Every X days, only weekdays']
 for(const [j,label] of labels.entries()){
  let y=306+j*65
  if(j===0||j===1&&t>28.85)rect(912,y-29,538,58,12,j===0?'#e9eeff':'#f1f4fa')
  text(label,938,y-1,25,j===0?'Med':'Reg',j===0?blue:ink)
 }
 highlight(912,341,538,59,28.83,30.23)
}
if(!daily)return
text('When should it stop repeating',905,321,26,'Bold');icon('info',1307,322,23,'#98a2b8')
for(const [i,label] of ['No end date','Ends on'].entries()){
 let y=384+i*78,sel=!!i===ends
 dot(923,y,14,paper,sel?tw:'#c1cbe0',3.7);if(sel)dot(923,y,8,tw)
 text(label,956,y-1,26)
}
rect(1140,429,306,69,12,paper,ends?tw:'#c2cae2',1.7)
icon('calendar',1173,464,25,dim);text(date?'8 Jan 2027':'Select date',1201,462,25,'Reg',date?ink:dim)
if(date)icon('x',1411,463,18,dim)
text(date?'4 future occurrences':ends?'':'365 future occurrences',1445,535,22,'Reg',ink,'right')
highlight(890,293,490,59,31.35,34.45)
highlight(896,428,210,68,34.5,36.45)
highlight(1136,425,315,78,36.34,37.08)
highlight(1214,507,247,57,39.23,42.3)
highlight(1289,562,164,77,42.3,43.56,38)
if(t>=37.02&&!date){
 box(682,233,442,416)
 text('January 2027',719,282,25,'Bold')
 icon('left',1021,282,23);icon('right',1082,282,23)
 for(let j=0;j<7;j++)text('MTWTFSS'[j],727+59*j,336,18,'Bold',dim,'center')
 for(let day=1;day<=31;day++){
 let i=day+3,x=727+59*(i%7),y=381+55*Math.floor(i/7)
 if(day===8&&t>37.54)dot(x,y,23,tw)
 text(String(day),x,y-1,23,'Med',day===8&&t>37.54?paper:day<4?'#abb4c6':ink,'center')
 }
 highlight(936,409,54,54,37.65,38.72,27)
}
}
function verify(){
shade(20,6,()=>rect(930,94,492,382,17,paper,hair,1.3))
text('Recurring tasks',961,147,27,'Bold');icon('info',1181,148,25,dim)
text('Edit',1349,147,24,'Med',blue)
for(let i=0;i<4;i++){let y=223+67*i
 text(['Tue, 5 Jan','Wed, 6 Jan','Thu, 7 Jan','Fri, 8 Jan'][i],966,y,26)
 icon('plus',1375,y,26,ink,1.6)
}
highlight(948,186,256,277,46.88,49.98)
}
const camera=[[0,1,0,0],[12.68,1,0,0],[13.66,1.29,18,118],[20.18,1.29,18,118],[21.62,1.18,244,0],[22.63,1.56,574,0],[24.3,1.56,574,0],[25.14,1.35,408,0],[26.92,1.35,408,0],[27.62,1.015,23,0],[29.96,1.015,23,0],[30.8,1.04,143,0],[34.5,1.04,143,0],[35.41,1.24,341,115],[38.95,1.24,341,115],[39.83,1.42,470,218],[43.31,1.42,470,218],[44.37,1.1,145,0],[45.33,1.42,470,0],[49.64,1.42,470,0],[50.37,1,0,0],[53.46,1,0,0],[55.14,1.28,0,140],[57.54,1.28,0,140],[58.55,1,0,0]]
const keys=[[0,1347,584],[8.1,1347,584],[10.4,499,428],[11.6,465,426],[12.27,345,407],[12.5,345,407],[13.8,724,495],[15.37,715,483],[16.5,789,538],[17.84,760,515],[20.25,760,515],[21.75,958,209],[22.85,1179,52],[24.6,1179,52],[25.9,1388,253],[27.1,1410,229],[27.42,1410,229],[28.27,1262,332],[29.4,1057,373],[30.1,1057,373],[31.63,1322,313],[33.43,1303,341],[35.05,1057,440],[35.92,924,463],[36.17,924,463],[36.96,1266,461],[37.12,1266,461],[37.95,973,442],[38.63,964,437],[38.81,964,437],[39.73,1435,553],[41.76,1435,553],[42.93,1380,607],[43.53,1380,607],[44.28,1272,266],[45.37,1180,50],[49.9,1181,49],[50.5,1553,48],[50.55,1553,48],[51.87,1128,431],[53.2,1167,421],[55.8,194,422],[56.61,94,408],[56.92,94,408],[57.37,301,490],[58.62,773,530],[59.56,1190,461]]
function stage(){
let [k,x,y]=stepper(camera)
const [cx,cy]=stepper(keys)
const base=1.025,dx=73,dy=120
shade(47,18,()=>rect(dx,dy,1640,787.2,26,paper),'#03072560')
group(()=>{
rect(dx,dy,1640,787.2,26);g.clip();g.translate(dx,dy);g.scale(base*k,base*k);g.translate(-x,-y)
if(t<12.38||t>=50.53)drawList();else panel()
})
alpha((1-scaleIn(58.23,.6))*scaleIn(8.3,.35),()=>pointer(dx+base*k*(cx-x),dy+base*k*(cy-y)))
}
function background(){
rect(0,0,W,H,0,grad(0,0,W,950,'#131c47','#18245c','#353975'))
let glow=g.createRadialGradient(1610,353,22,1610,353,1040);glow.addColorStop(0,'#6874ed98');glow.addColorStop(1,'#5663dd00')
rect(0,0,W,H,0,glow)
for(let j=0;j<7;j++)dot(1890,-180,500+j*81,null,'#cedaff13',1.9)
for(let j=0;j<3;j++)dot(-120,980,290+j*95,null,'#7ff3dc18',2)
for(let i=0;i<11;i++)for(let j=0;j<12;j++)dot(1660+i*26,300+j*26,1.7,'#dadbfd35')
}
function star(x,y,d,col){move(x,y,()=>path('M0 -1Q.09 -.08 1 0Q.08 .08 0 1Q-.09 .08 -1 0Q-.09 -.08 0 -1',col),d,.07*s(t*2))}
function header(step){
const heads=['','Check the due date','Choose Daily','Set the end date','Verify the schedule','Complete the first task']
rect(73,36,49,49,13,sea);icon('repeat',97,60,30,nav,2.3)
text('Teamwork',141,59,29,'Bold',paper)
line(319,44,319,79,'#7983ba',2)
text('Repeating tasks',348,60,27,'Med','#d6defb')
if(!step)return
let w=width(heads[step],30,'Bold')
text(heads[step],1840,60,30,'Bold',paper,'right')
for(let k=1;k<=5;k++){
 const x=1840-w-244+(k-1)*43
 if(k<step){dot(x,62,16,sea);icon('check',x,62,18,nav,3)}
 else if(k===step){dot(x,62,17,paper);text(k+'',x,61,20,'Bold',nav,'center')}
 else dot(x,62,7,'#8a95cf')
}
}
function intro(){
for(let j=0;j<13;j++)for(let i=0;i<5;i++)dot(114+i*27,205+j*27,1.6,'#ffffff17')
text('A QUICK GUIDE WITH NORA',118,229,25,'Bold',sea)
const k=1-scaleIn(4.15,.45)
text('Set up a',111,354,112,'Bold',paper)
text('repeating',109,482,125,'Black',sea)
text('task',109,619,125,'Black',paper)
star(421,621,18,gold);star(464,580,10,sea)
text('One launch week. Five form checks.',118,770,39,'Med','#f4f5ff')
move(1265,446+8*s(t*1.55),()=>{
shade(33,20,()=>rect(-332,-205,664,410,34,paper),'#03082c58')
rect(-332,-205,664,98,34,tw);rect(-332,-157,664,50,0,tw)
text('Launch week',-290,-154,36,'Bold',paper);icon('calendar',271,-153,38,paper)
;['MON','TUE','WED','THU','FRI'].forEach((day,j)=>{
 let x=-248+j*124
 text(day,x,-51,20,'Bold',dim,'center')
 text(''+(4+j),x,6,42,'Bold',ink,'center')
 dot(x,111,33,'#edf0fd','#dce3fa',2)
 let p=scaleIn(1+j*.35,.4)
 if(p>.005)move(x,111,()=>{dot(0,0,33,'#5fe2bd');icon('check',0,0,40,'#104944',2.9)},p+.12*s(p*pi))
})
},.96+.04*scaleIn(0,.6),-.042+.008*s(t))
star(1640,207,33,gold);star(1700,242,14,sea)
move(923,704,()=>{dot(0,0,74,'#273571','#96a3fa',2);icon('repeat',0,0,86,sea,1.85)},1,.25*s(t*1.7))
}

function presenter(img){
 const x=1703,y=791,r=173
 shade(25,10,()=>dot(x,y,r+6,paper),'#0c143e61')
 dot(x,y,r+6,paper)
 group(()=>{
 dot(x,y,r,'#5365a8');g.clip();g.drawImage(img,448*Math.round(5*level[n]),0,448,448,x-r-3,y-r+2+2*s(t*2),2*r+6,2*r+6)
 })
 dot(x,y,r+1,null,sea,5)
 rect(x-158,932,316,57,28,'#121932','#6e7db4',1)
 for(let i=0;i<5;i++){
 let h=4+cl(level[n]*(.9+.38*s(14*t+i*1.4)))*(i===2?29:i===1||i===3?23:14)
 rect(x-133+i*7,961-h/2,4,h,2,sea)
 }
 text('Nora',x-86,959,25,'Bold',paper)
 text('AI assistant',x-12,960,23,'Med','#cad3ff')
}

function label(step,label){
  rect(73,36,49,49,13,sea);icon('check',97,60,30,nav,2.3)
  text(title,143,59,33,'Bold',paper,'left',1040)
  text(label,1840,60,31,'Med',sea,'right',600)
}
function guide(step,p){
  label(step,'Step '+(step+1)+' of '+chapters.length)
  shade(36,12,()=>rect(73,120,1640,785,30,paper))
  rect(73,120,560,785,30,'#e7edff')
  text('ILLUSTRATED GUIDE',126,212,24,'Black',tw)
  headings.forEach((h,i)=>{
    const y=326+i*108
    if(step===i)rect(104,y-42,502,82,20,paper)
    dot(157,y,25,i===step?tw:i<step?sea:'#d2dcf9')
    if(i<step)icon('check',157,y,25,ink,3)
    else text(String(i+1),157,y,24,'Bold',i===step?paper:nav,'center')
    text(h,207,y,29,'Bold',step===i?tw:dim,'left',375)
  })
  const h=headings[step],u=ease(p*7)
  move(684,0,()=>{
    if(examples?.[step]){
      text('EXAMPLE',0,200,23,'Black',teal)
      rect(0,236,803,78,14,'#e0f9f3')
      text(examples[step],24,275,32,'Bold',teal,'left',750)
    }else text('0'+(step+1),0,252,80,'Black',tw)
    text(h,0,371,59,'Bold',ink,'left',871)
    rect(0,426,750*u+1,7,3,sea)
    let line='',y=522
    const lineWords=captions.filter(x=>x.frame>=chapters[step].start&&x.frame<chapters[step].end).map(x=>x.txt).join(' ').split(/\s+/)
    for(const word of lineWords){
      if(line&&width(line+' '+word,37,'Reg')>777){text(line,0,y,37,'Reg',dim,'left',777);line='';y+=53}
      line+=(line?' ':'')+word
    }
    text(line,0,y,37,'Reg',dim,'left',777)
  })
  pointer(553,326+108*(step?step-1+u:0)+s(t*2)*4)
}
function slack(step,p){
  const at=step+p
  const green='#00795c',berry='#4a154b',scheduled=at>=4.29,picked=at>=4.54,menu=at>=2.65&&at<3.77
  label(step,['Desktop walkthrough','Write your message','Find the schedule button','Pick a delivery time','Check the queue'][step])
  const msg='The launch checklist is ready for review.'
  shade(36,12,()=>rect(73,120,1640,785,30,paper))
  rect(73,120,366,785,30,berry);rect(400,120,38,785,0,berry)
  text('Workspace',116,196,39,'Black',paper)
  text('Home',117,290,31,'Med',paper)
  if(scheduled)rect(95,334,321,63,12,paper)
  text('Drafts & sent',117,364,31,'Med',scheduled?berry:paper)
  text('Channels',117,502,29,'Med','#ebc5ee')
  if(!scheduled)rect(95,545,321,63,12,paper)
  text('#  launch',117,576,32,'Bold',scheduled?paper:berry)
  text(scheduled?'Drafts & sent':'#  launch',496,197,42,'Black')
  line(438,333,1713,333,hair,2)
  if(scheduled){
    for(const [j,str] of ['Drafts','Scheduled','Sent'].entries()){
      let x=[498,670,921][j],active=!!j===picked&&j<2
      text(str,x,286,32,'Bold',active?ink:dim)
      if(active)rect(x,326,j?164:96,6,2,green)
    }
    if(picked){
      rect(503,394,962,208,18,smoke,hair,2)
      text('#  launch',550,457,33,'Bold')
      text('Tomorrow at 9:00 AM',1402,457,30,'Med',green,'right')
      text(msg,550,539,34)
      if(at>4.75) dots(1431,503)
    }
  }else{
    text('Messages',496,286,31,'Bold');rect(496,326,150,6,2,green)
    text('Files',716,286,31,'Med',dim)
    text('Today',965,434,27,'Bold',dim,'center')
    line(500,434,885,434,hair);line(1045,434,1507,434,hair)
    rect(500,554,950,278,17,paper,'#a4a9b2',2)
    const letters=at>=3.77?0:Math.round(msg.length*cl((at-1.26)*1.5))
    text(letters?msg.slice(0,letters):'Message #launch',539,638,34,'Reg',letters?ink:dim)
    dot(555,768,31,light);icon('plus',555,768,31)
    text('Aa',641,767,30,'Med',dim)
    rect(1265,730,155,76,14,letters?green:light)
    icon('timer',1308,768,41,letters?paper:dim,2)
    line(1352,741,1352,795,paper,2)
    icon('down',1386,768,30,letters?paper:dim)
    if(at>=2.14&&at<2.65){rect(1355,726,68,84,11,'#ffbb1825',gold,5);tooltip(1384,655,'Schedule message',26)}
    if(menu){
      shade(22,10,()=>rect(954,382,474,325,21,paper,hair,2))
      text('Schedule message',993,439,31,'Bold')
      if(at>=3.12)rect(963,485,457,78,12,'#d8f7ee')
      text('Tomorrow at 9:00 AM',994,524,31,'Med',green)
      text('Custom time',994,629,30)
    }
    if(at>=3.77){rect(537,470,645,65,17,'#d8f7ee');text('Scheduled for tomorrow at 9:00 AM',565,502,29,'Med',green)}
  }
  const route=[[0,270,583],[1,270,583],[1.26,768,661],[1.91,1020,682],[2.2,1385,772],[2.7,1385,772],[3.17,1294,532],[3.8,1294,532],[4.27,350,364],[4.32,350,364],[4.53,767,295],[4.6,767,295],[4.84,1399,512]]
  const [x,y]=stepper(route,at)
  if(at>=1)pointer(x,y)
  if(step===0)text('Write it tonight. Send it tomorrow.',508,489,39,'Bold',green)
}

// Keep the recording on its native aspect ratio. Time the short real
// screen capture to the narrated action, holding the end state to explain it.
let images=[]
// Center the actual control before the click. The destination can have
// a different crop, so release the pointer before showing that frame.
function exampleScreen(j,p){
  const clip=clips[j],hit=clip.pointer
    const point=hit.pointOnly,after=!point&&p>=(clip.label.startsWith('Open ')? .74 : .46)
  const sheet=clip.before==='Sheet',total=clip.label==='Show week total',days=clip.label==='Show day totals'
  const row=point&&sheet&&clip.label.startsWith('Show ')&&!total&&!days
  const x=40,y=129,k=1.24
  label(j,headings[j])
  shade(24,10,()=>rect(x,y,1184*k,620*k,22,paper))
  group(()=>{
    rect(x,y,1184*k,620*k,22);g.clip();g.translate(x,y);g.scale(k,k)
    const rise=ease((p-.06)/.22),fall=ease((p-.77)/.22)
    const focus=point?rise-fall:after?0:1
      const entry=row&&clip.example.rows.find(r=>'Show '+r[0]===clip.label)
      const blank=entry?entry.slice(2).indexOf(0):-1
      const target=row?lerp(clip.pointer.x,614,ease((p-.12)/.24))+(blank>0?blank*99*ease((p-.45)/.21):0):days?614:hit.x
    const z=1+focus*(row?.55:total?1.06:.76)
    g.translate(-Math.min(1184*(z-1),Math.max(0,target*z-592)),-Math.min(620*(z-1),Math.max(0,hit.y*z-310)))
    g.scale(z,z)
    g.drawImage(images[after?images.length-1:0],0,0,1184,620)
    if(after)return
    const w=total?49:clip.label.startsWith('Choose ')?132:point?67:55
    const a=point?rise-fall:1
    alpha(a,()=>{
        if(row||days){
          rect(days?508:12,hit.y-(row?18:19),days?651:1140,row?47:38,9,'#1c82e612','#2d61d9',2)
          rect(target-38,hit.y-14,76,32,7,'#ffca4220','#df8800',2)
        }
      else rect(hit.x-w,hit.y-17,w*2,34,9,'#f4b83b21','#e39200',2.3)
      const approach=ease((p-.01)/.22)
      pointer(target+30*(1-approach),hit.y+9+25*(1-approach))
    })
  })
  text('TEAMWORK',1703,210,28,'Black',sea,'center')
  text('Step '+(j+1)+' of '+clips.length,1703,278,39,'Bold',paper,'center')
  const gap=Math.min(36,284/clips.length)
  clips.forEach((_,i)=>rect(1703+gap*(i-clips.length/2)+3,327,gap-6,8,4,i<=j?sea:'#ffffff44'))
  text('Sample data',1703,410,28,'Med','#dae4ff','center')
    if(row||days||total){
      const r=row&&clip.example.rows.find(r=>'Show '+r[0]===clip.label)
      const minutes=total?clip.example.total:days?clip.example.daily[0]:r?.[2]
      if(minutes){
        text(total?'WEEK TOTAL':days?'MONDAY TOTAL':'MONDAY',1703,492,23,'Black',sea,'center')
        text([Math.floor(minutes/60)?Math.floor(minutes/60)+'h':'',minutes%60?minutes%60+'m':''].filter(Boolean).join(' '),1703,555,54,'Black',paper,'center')
        if(r)text(r[0],1703,607,25,'Bold',paper,'center',313)
      }
    }
}
function navigation(j,p){
  if(clips[j].example||clips[j].before)return exampleScreen(j,p)
    const {pointer:hit,label:action}=clips[j],after=p>=(action.startsWith('Sidebar:')?.83:.47)
  const side=action.startsWith('Sidebar:')&&!after
  label(j,'Teamwork   /   Step '+(j+1)+' of '+clips.length)
  const x=70,w=1460
  rect(x,139,w,733,32,'#f1f5ff')
  text(headings[j],x+58,226,62,'Black',ink,'left',1260)
  const y=310,h=418
  const target=after?clips[j+1]?.pointer:hit
  const tab=(after?clips[j+1]?.label:action)?.startsWith('Tab: ')
  const k=(side?2.74:after&&!target?1.23:tab?2.18:1.79)*(1+.06*ease(p/.38)*(after?0:1))
  const left=target?Math.max(tab&&target.x>265?Math.min(205*k,target.x*k-170):0,Math.min(1184*k-w,target.x*k-w*.43)):0
  const top=target?Math.max(0,Math.min(620*k-h,target.y*k-h*.48)):0
  group(()=>{
    rect(x,y,w,h,0,paper);g.clip()
    g.translate(x-left,y-top);g.scale(k,k)
    g.drawImage(images[after?images.length-1:0],0,0,1184,620)
    if(side){
      line(205,0,205,620,hair,1)
      text('Left sidebar',255,hit.y,16,'Bold',dim)
      icon('left',236,hit.y,17,tw,2.4)
    }
    if(!after){
      const a=ease((p-.02)/.26)
      const size=side?107:action.startsWith('Choose ')?149:Math.min(88,Math.max(37,width(action.replace(/^Tab: /,''),15,'Med')/2+14))
      alpha(a,()=>rect(hit.x-size,hit.y-19,size*2,38,9,'#ffb82716','#e69000',1.8))
        alpha(1-cl((p-(side?.74:.37))/.08),()=>pointer(hit.x+50*(1-a),hit.y+60*(1-a)))
    }
  })
  line(x,y,x+w,y,hair);line(x,y+h,x+w,y+h,hair)
  const count=clips.length,cell=Math.min(358,1350/Math.min(4,count))
  clips.slice(0,4).forEach(({label},i)=>{
    const px=x+71+cell*i
    dot(px,800,21,i===j?tw:i<j?sea:'#dce3fa')
    if(i<j)icon('check',px,800,22,ink,3)
    else text(String(i+1),px,800,21,'Bold',i===j?paper:dim,'center')
    text(headings[i],px+37,800,29,'Bold',i===j?tw:dim,'left',cell-85)
  })
  if(count<4)text('Private data hidden',x+w-60,800,24,'Med',dim,'right')
}
function browser(j,p){
  if(workspace)return navigation(j,p)
    label(j,(clips[j].product||'Teamwork')+'   /   '+headings[j])
  const {pointer:hit}=clips[j],starts=clips[j-1]?.pointer||{x:95,y:460}
  const k=1490/1184
  const x=66,y=119
    const index=images.length===2?Number(p>=.39):Math.floor(cl((p-.34)/.24)*(images.length-1))
  shade(36,14,()=>rect(x,y,1490,620*k,24,paper))
  group(()=>{
    rect(x,y,1490,620*k,24);g.clip()
    g.translate(x,y);g.scale(k,k)
    if(hit.still){g.drawImage(images[0],0,0,1184,620);return}
    const focus=cl((p-.04)/.29)*cl((1-p)/.19)
      const zoom=1+ease(focus)*(hit.pointOnly?.63:.44)
      const anchorX=hit.pointOnly?cl((hit.x-285)/610)*1184:hit.x
      g.translate(anchorX*(1-zoom),hit.y*(1-zoom));g.scale(zoom,zoom)
    g.drawImage(images[index],0,0,1184,620)
    const motion=ease((p-.06)/.26)
    const cx=lerp(starts.x,hit.x,motion),cy=lerp(starts.y,hit.y,motion)
      if(hit.pointOnly){
        alpha(ease(focus),()=>rect(hit.x-42,hit.y-15,84,30,8,'#ffc43b15','#e99d16',1.8))
      }else if(p>.27&&p<.53){
      const a=(p-.27)/.26
      dot(hit.x,hit.y,16+15*s(a*pi),'#ffb82740','#ec9505',2)
    }
      alpha(hit.pointOnly?1:1-cl((p-.51)/.15),()=>pointer(cx,cy+(hit.pointOnly?10:0)))
  })
    if(clips[j].example||clips[j].product){
      text('STEP '+(j+1)+' OF '+clips.length,1715,226,29,'Black',sea,'center')
      text(clips[j].product?'Practice session':'Sample data',1715,284,26,'Med',paper,'center')
      clips.forEach((_,i)=>rect(1600+i*220/clips.length,338,220/clips.length-5,8,4,i<=j?sea:'#ffffff44'))
    }
}
g.scale(2/3,2/3)
function frame(img,i){
 n=i
 const j=chapters.findIndex(a=>a.end>n),chapter=chapters[j]
 const p=(n-chapter.start)/(chapter.end-chapter.start)
 t=markers?lerp(markers[j],markers[j+1],p):i/24
 g.lineJoin='round';g.lineCap='round'
 background()
 if(kind==='teamwork'){
   let a=scaleIn(5.04,.48)
   if(a<1)alpha(1-a,()=>move(-60*a,0,intro))
   if(a>0)alpha(a,()=>move(60*(1-a),0,stage))
   header(t<5.3?0:t<21.16?1:t<30.96?2:t<43.94?3:t<50.7?4:5)
 }else if(kind==='browser')browser(j,p)
 else if(kind==='slack')slack(j,p)
 else guide(j,p)
 presenter(img)
 const cap=captions.findLast(o=>n>=o.frame)
 if(cap&&n<level.length-7){
   let size=40,w=Math.min(1355,width(cap.txt,size,'Med'))+78
   rect(789-w/2,949,w,88,22,'#0b102ac9')
   text(cap.txt,789,989,size,'Med',paper,'center',1355)
 }
 rect(0,1072,1920,8,0,'#ffffff28');rect(0,1072,W*(n+1)/level.length,8,0,sea)
}

async function run(){
 const img=await loadImage(require('node:path').resolve(__dirname,'../../../../public/approved-avatar/zoom-poses.webp'))
 if(img.width!==2688||img.height!==448)throw Error('Missing poses')
 const enc=spawn('ffmpeg',['-nostdin','-loglevel','error','-f','rawvideo','-pix_fmt','rgba','-r','24','-s','1280x720','-i','-',
   '-f','s16le','-ar','24000','-ac','1','-i','voice.raw','-c:a','aac','-b:a','128k','-ar','48000',
   '-c:v','libx264','-crf','18','-preset','veryfast','-threads','2','-pix_fmt','yuv420p','-movflags','+faststart','tutorial.mp4'],
   {stdio:['pipe','ignore','inherit'],windowsHide:true})
 const done=once(enc,'exit')
 for(let i=0;i<level.length;i++){
   if(kind==='browser'){
     const j=chapters.findIndex(a=>a.start===i)
     if(j>=0){
       images=await Promise.all(clips[j].frames.map(data=>loadImage(Buffer.from(data,'base64'))))
       if(!images.every(im=>im.width===1184&&im.height===620))throw Error('Invalid training capture')
     }
   }
   frame(img,i)
   if(!enc.stdin.write(canvas.data()))await once(enc.stdin,'drain')
 }
 enc.stdin.end()
 const [code]=await done
 if(code)throw Error('Encoding failed')
}
run().catch(()=>process.exit(1))
