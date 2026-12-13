'use strict';

module.exports = function settings(control) {
  const router=require('express').Router();
  router.route('/').all((_req,res,next)=>{res.set('Cache-Control','no-store');next();})
    .get(async (_req,res)=>{
      try {res.json(await control.refresh());}
      catch {res.sendStatus(503);}
    })
    .put(async (req,res)=>{
      try {
        const result=await control.save(req.body||{});
        if(!result)return res.status(409).json({error:'Invalid or outdated selection. Reload settings.'});
        res.json(result);
      }catch {res.sendStatus(503);}
    });
  return router;
};
