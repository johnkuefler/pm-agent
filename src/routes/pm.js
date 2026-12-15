'use strict';
const {requireAuth,requireOperatorAuth}=require('../middleware/auth');
module.exports=function register(app,pm) {
  const router=require('express').Router();
  router.use(requireAuth,requireOperatorAuth,(req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    if(req.operatorAuthority!=='dashboard')return res.sendStatus(403);
    next();
  });
  router.get('/',async(req,res)=>{
    try{res.json(await pm.view());}catch{res.sendStatus(503);}
  });
  router.post('/',async(req,res)=>{
    try{res.json(await pm.control(req.body||{}));}
    catch(e){res.status(e.pm?409:503).json({error:e.pm||'unavailable'});}
  });
  app.use('/admin/brain/pm',router);
};
