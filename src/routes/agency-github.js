'use strict';
module.exports=function register(app,github){
  const hook=require('express').Router();
  hook.post('/',async(req,res)=>{
    try{
      const accepted=await github.webhook(req.rawBody,req.get('x-hub-signature-256'));
      res.status(accepted?204:403).end();
    }catch{res.status(503).end();}
  });
  app.use('/webhook/agency-github',hook);
};
