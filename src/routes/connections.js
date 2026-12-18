'use strict';

const {Router}=require('express');
const reserved=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const states=new Set(['reserved','saved','connected','paused','challenge','expired','unverified','unavailable','approved']);

function command(input){
  const {action,id,box}=input||{};
  if(!['save','remove','test','pause','resume','verify'].includes(action))return;
  if(Object.keys(input).some(k=>!['action','id','box'].includes(k)))return;
  if(action!=='save'&&id!=='teamwork'&&!(action==='remove'&&typeof id==='string'&&reserved.test(id)))return;
  if(['save','verify'].includes(action)){
    if(typeof box!=='string'||!/^[0-9a-zA-Z+/]{550,10000}={0,2}$/.test(box))return;
    return {op:'connections',action,box,...action==='verify'&&{id:'teamwork'}};
  }
  return {op:'connections',action,id};
}

// Project only the fields operators need. Never return raw worker packets.
function summary({accounts,nonce,spki}){
  if(!/^[a-f0-9]{48}$/.test(nonce)||!/^[A-Za-z0-9+/=]{500,650}$/.test(spki))throw Error('Invalid ticket');
  return {nonce,spki,accounts:accounts.map(({id,label,enabled,state,checked})=>{
    if((id!=='teamwork'&&!reserved.test(id))||!/^[a-zA-Z0-9 ._-]{1,47}$/.test(label)||!states.has(state))
      throw Error('Invalid account');
    return {id,label,enabled:enabled===true,state,checked:checked?new Date(checked).toISOString():null};
  })};
}
function registerConnections(app,{bridge,browserTasks,agency,requireAuth,requireOperatorAuth}){
  const router=Router();
  router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!process.env.DASHBOARD_PASSWORD||!process.env.NORA_API_KEY)return res.sendStatus(503);
    if(req.query.key||!req.headers.authorization)return res.sendStatus(401);
    next();
  },requireAuth,requireOperatorAuth);
  async function run(res,cmd){
    if(!cmd)return res.sendStatus(400);
    if(!bridge?.ready())return res.sendStatus(['rehearsal','recording','working'].includes(bridge?.watch().phase)?423:503);
    try{
      const data=await bridge.run(rpc=>rpc(cmd));
      res.json(summary(data));
    }catch{res.sendStatus(409);}
  }
  router.get('/knowledge',async(req,res)=>{
    try{res.json(await agency.health());}catch{res.sendStatus(503);}
  });
  router.get('/approvals',async(req,res)=>{
    try{res.json(await browserTasks.list());}catch{res.sendStatus(503);}
  });
  router.post('/approvals',async(req,res)=>{
    if(!req.is('application/json'))return res.sendStatus(400);
    try{res.sendStatus(await browserTasks.decide(req.body)?200:409);}catch{res.sendStatus(503);}
  });
  // Watching is passive. It never takes a lease or asks Chrome for a frame.
  router.get('/watch',(req,res)=>res.json(bridge?.watch(req.query.after)||{phase:'offline'}));
  router.get('/',(req,res)=>run(res,{op:'connections',action:'status'}));
  router.post('/',(req,res)=>run(res,req.is('application/json')&&command(req.body)));
  app.use('/admin/connections',router);
}
module.exports={registerConnections,command,summary};
