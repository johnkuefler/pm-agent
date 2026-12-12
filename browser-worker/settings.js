'use strict';
const path=require('node:path');
const os=require('node:os');
const home=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),'NoraTraining');
const site='https://limelightmarketing4.teamwork.com';
const training=1728200;
module.exports={home,profile:path.join(home,'browser'),site,training};
