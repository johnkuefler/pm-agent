'use strict';

const {requireAuth,requireOperatorAuth}=require('../middleware/auth');

module.exports=function register(app,control) {
  const router=require('express').Router();
  router.use(requireAuth,requireOperatorAuth,(req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    if(req.operatorAuthority!=='dashboard')return res.sendStatus(403);
    next();
  });
  router.get('/',async(req,res)=>{
    try{res.json(await control.view());}catch{res.sendStatus(503);}
  });
  router.post('/',async(req,res)=>{
    try{
      const state=await control.decide(req.body||{});
      if(!state)return res.status(409).json({error:'Not eligible or no longer current. Refresh and check the comparison.'});
      res.json(state);
    }catch{res.sendStatus(503);}
  });
  app.use('/admin/brain/learning',router);
};
