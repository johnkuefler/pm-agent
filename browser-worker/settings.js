'use strict';
const path=require('node:path');
const os=require('node:os');
const hosted=process.env.NORA_HOSTED_BROWSER==='1';
const home=hosted?'/data/nora':path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),'NoraTraining');
const site='https://limelightmarketing4.teamwork.com';
const training=1728200;
module.exports={hosted,home,profile:path.join(home,'browser'),site,training};
