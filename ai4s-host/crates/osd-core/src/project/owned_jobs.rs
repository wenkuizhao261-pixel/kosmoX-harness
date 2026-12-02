//! Keep one research-core stdio connection per workspace while a desktop owns its jobs.
use super::research_service::Scope;
use crate::{env::Env, runtime};
use serde_json::{json, Value};
use std::{
    collections::HashMap, io::{BufRead, BufReader, Read, Write}, path::PathBuf,
    process::{Child,ChildStdin,Stdio}, sync::{mpsc, Arc, Mutex, OnceLock}, thread,
    time::{Duration,Instant},
};

type Pool = HashMap<(PathBuf,String),Arc<Mutex<Option<Owner>>>>;
static OWNERS:OnceLock<Mutex<Pool>>=OnceLock::new();
const MAX_REPLY:usize=4*1024*1024;

struct Owner {
    child: Child,
    input: Option<ChildStdin>,
    lines: mpsc::Receiver<Vec<u8>>,
    sequence:u64,
    pending:Option<u64>,
    channel_error:Option<String>,
}
impl Owner {
    fn start(scope:&Scope)->Result<Self,String>{
        let python=std::env::var_os("KOSMOX_PYTHON").map(PathBuf::from)
            .filter(|p|p.is_absolute()&&p.is_file()).ok_or("Research environment unavailable")?;
        let mut cmd=runtime::quiet_command(python);
        let mut child=cmd.args(["-I","-B","-m","kosmox","api"]).arg(&scope.records)
            .arg("--workspace").arg(&scope.workspace).args(["--actor","local-user"])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .spawn().map_err(|e|e.to_string())?;
        let input=child.stdin.take();
        let stdout=child.stdout.take().ok_or("Missing scientific service output")?;
        let (sender,lines)=mpsc::sync_channel(1);
        thread::spawn(move ||{
            let mut reader=BufReader::new(stdout);
            loop{
                let mut line=Vec::new();
                match (&mut reader).take((MAX_REPLY+1) as u64).read_until(b'\n',&mut line){
                    Ok(n) if n>0&&n<=MAX_REPLY&&line.ends_with(b"\n")=>if sender.send(line).is_err(){break},
                    _=>break,
                }
            }
        });
        Ok(Self{child,input,lines,sequence:0,pending:None,channel_error:None})
    }
    fn wait_for_reply(&mut self, timeout:Duration)->Result<Value,String>{
        let id=self.pending.ok_or("No outstanding research request")?;
        let line=match self.lines.recv_timeout(timeout){
            Ok(line)=>line,
            Err(mpsc::RecvTimeoutError::Timeout)=>return Err("Awaiting the previous receipt. Query by the original request ID.".into()),
            Err(mpsc::RecvTimeoutError::Disconnected)=>{
                let reason="Research service stopped responding. Job outcomes are unknown.".to_owned();
                self.channel_error=Some(reason.clone());
                return Err(reason);
            }
        };
        let reply=serde_json::from_slice::<Value>(&line).ok().filter(|reply|reply["api"]==1 && reply["id"]==id);
        match reply{
            Some(reply)=>{self.pending=None;Ok(reply)}
            None=>{
                let reason="Invalid scientific service reply. Job outcomes are unknown.".to_owned();
                self.channel_error=Some(reason.clone());
                Err(reason)
            }
        }
    }
    fn exchange(&mut self,op:&str,args:Value, timeout:Duration)->Result<Value,String>{
        if let Some(error)=&self.channel_error {return Err(error.clone())}
        // Only one stdio request may be in flight. A late matching reply brings
        // the stream back in sync. A query may then read its persisted receipt.
        if self.pending.is_some(){self.wait_for_reply(Duration::ZERO)?;}
        self.sequence+=1;
        let message=json!({"id":self.sequence,"api":1,"op":op,"args":args});
        let input=self.input.as_mut().ok_or("Research connection closed")?;
        self.pending=Some(self.sequence);
        if let Err(error)=writeln!(input,"{message}").and_then(|_|input.flush()){
            self.channel_error=Some(format!("Could not send the request. Job outcomes are unknown: {error}"));
            return Err(self.channel_error.clone().unwrap());
        }
        self.wait_for_reply(timeout)
    }
}
impl Drop for Owner {
    fn drop(&mut self){
        self.input.take();
        let end=Instant::now()+Duration::from_secs(3);
        while matches!(self.child.try_wait(),Ok(None)) && Instant::now()<end {thread::sleep(Duration::from_millis(20));}
        if matches!(self.child.try_wait(),Ok(None)){let _=self.child.kill();}
        let _=self.child.wait();
    }
}

pub fn call(env:&Env,project:&str,work:&str,action:&str,mut args:Value)->Result<Value,String>{
    let op=match action {"submit"=>"job.submit","read"=>"job.read","list"=>"job.list","cancel"=>"job.cancel",_=>return Err("Unknown job action".into())};
    let scope=Scope::open(env,project,work).map_err(|e|e.message.to_string())?;
    let params=args.as_object_mut().ok_or("Invalid job arguments")?;
    if params.contains_key("work_id"){return Err("Work is supplied by the host".into())}
    params.insert("work_id".into(),json!(work));
    let pool=OWNERS.get_or_init(Default::default);
    let slot=pool.lock().map_err(|_|"Research service unavailable")?.entry((scope.records.clone(),scope.copy_id.clone())).or_default().clone();
    let mut owner=slot.lock().map_err(|_|"Research connection unavailable")?;
    if let Some(existing)=owner.as_mut(){
        if existing.child.try_wait().map_err(|e|e.to_string())?.is_some(){owner.take();}
    }
    if owner.is_none(){*owner=Some(Owner::start(&scope)?);}
    // An unanswered request does not terminate other jobs owned by this process.
    let reply=owner.as_mut().unwrap().exchange(op,args,Duration::from_secs(30))?;
    if reply["ok"]==true {Ok(reply["data"].clone())}
    else {Err(format!("{}: {}",reply["error"]["code"].as_str().unwrap_or("failed"), reply["error"]["message"].as_str().unwrap_or("Job could not be completed")))}
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn late_receipt_preserves_the_owner_and_no_new_write_is_sent_before_drain(){
        // An actual stdio handle is used for writes; the channel lets the test
        // deliver the two service receipts in the exact problematic sequence.
        #[cfg(windows)]
        let mut cmd=runtime::quiet_command("findstr.exe");
        #[cfg(windows)]
        cmd.arg("unused-text");
        #[cfg(not(windows))]
        let mut cmd=runtime::quiet_command("cat");
        let mut child=cmd.stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
        let pid=child.id();
        let input=child.stdin.take();
        let (send,lines)=mpsc::channel();
        let mut owner=Owner{child,input,lines,sequence:0,pending:None,channel_error:None};
        assert!(owner.exchange("job.submit", json!({"request_id":"first"}),Duration::ZERO).is_err());
        assert!(owner.exchange("job.read",json!({}),Duration::ZERO).is_err());
        assert_eq!(owner.sequence,1);
        assert_eq!(owner.child.id(),pid);
        assert!(owner.child.try_wait().unwrap().is_none());
        send.send(br#"{"api":1,"id":1,"ok":true}"#.to_vec()).unwrap();
        send.send(br#"{"api":1,"id":2,"ok":true,"data":{"status":"running"}}"#.to_vec()).unwrap();
        let result=owner.exchange("job.read",json!({}),Duration::from_secs(1)).unwrap();
        assert_eq!(result["data"]["status"],"running");
        assert_eq!(owner.pending,None);
        assert!(owner.child.try_wait().unwrap().is_none());
    }
}

pub fn shutdown(){
    if let Some(pool)=OWNERS.get(){
        let owners=pool.lock().map(|mut entries|std::mem::take(&mut *entries)).unwrap_or_default();
        for slot in owners.into_values(){if let Ok(mut owner)=slot.lock(){owner.take();}}
    }
}
