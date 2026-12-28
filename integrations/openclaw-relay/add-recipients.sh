set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"
umask 077
node --input-type=module - "$@" <<'NODE'
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const plugin=join(homedir(),'.local/share/paisay-dou-relay/index.js');
const settings=join(homedir(),'.config/paisay-dou/relay.env');
const read=p=>readFileSync(p,'utf8');
const run=(cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8',stdio:['ignore','pipe','pipe']});
const config=()=>JSON.parse(run('openclaw','config','get','channels.whatsapp','--json'));
const service='openclaw-gateway.service';
const restart=()=>run('systemctl','--user','restart',service);
const additions=process.argv.slice(2);
const valid=n=>/^\+[1-9]\d{6,14}$/.test(n);
const merge=list=>[...new Set([...list,...additions])];
function replace(path,value){
  const tmp=path+'.update-'+process.pid;
  writeFileSync(tmp,value,{mode:0o600,flag:'wx'});
  try{renameSync(tmp,path);}catch(e){unlinkSync(tmp);throw e;}
}
function update(){
  if(!additions.length||!additions.every(valid))throw Error();
  const c=config(),account=c.accounts?.default;
  const scoped=Array.isArray(account?.allowFrom);
  const list=scoped?account.allowFrom:c.allowFrom;
  if(!Array.isArray(list)||!list.every(valid))throw Error();
  const key='channels.whatsapp.'+(account?'accounts.default.':'')+'allowFrom';
  const before=read(plugin),env=read(settings);
  const old='phone(sender)===process.env.PD_RELAY_TEST_SENDER';
  const matcher="process.env.PD_RELAY_TEST_SENDER.split(',').includes(phone(sender))";
  const active=env.match(/^PD_RELAY_TEST_SENDER=(.*)$/m)?.[1];
  let code=before,newEnv=env;
  if(active){
    if(!active.split(',').every(valid))throw Error();
    code=before.replace(old,matcher);
    if(!code.includes(matcher))throw Error();
    newEnv=env.replace(/^PD_RELAY_TEST_SENDER=.*$/m,'PD_RELAY_TEST_SENDER='+merge(active.split(',')).join(','));
  }
  let wrote=false;
  try{
    if(code!==before)replace(plugin,code);
    if(newEnv!==env)replace(settings,newEnv);
    run('openclaw','config','set',key,JSON.stringify(merge(list)),'--strict-json');
    wrote=true;
    const after=config();
    const saved=after.accounts?.default?.allowFrom??after.allowFrom;
    if(!merge(list).every(n=>saved.includes(n)))throw Error();
    restart();
  }catch(e){
    if(wrote){
      if(account&&!scoped)run('openclaw','config','unset',key);
      else run('openclaw','config','set',key,JSON.stringify(list),'--strict-json');
    }
    if(code!==before)replace(plugin,before);
    if(newEnv!==env)replace(settings,env);
    restart();
    throw e;
  }
}
try{update();console.log('Approved numbers saved. Gateway restarted. No messages sent.');}
catch{console.error('Could not verify the relay update. Check the OpenClawGateway installation and allowlist.');process.exitCode=1;}
NODE
