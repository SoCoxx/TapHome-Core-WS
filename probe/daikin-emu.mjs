// A test Daikin split unit for a TEST Daikin interface: the classic local HTTP API of Daikin WiFi adapters
// (BRP069…: /common/basic_info, /aircon/get_control_info, …, "key=value,…" answers) plus the UDP discovery
// answer on port 30050. Logs every request the Core sends, known or not. Run it on any machine the Core can reach,
// check, then delete the interface. Stop it with Ctrl+C (or kill its PID).
//
// Usage: node probe/daikin-emu.mjs [httpPort=47105] [udpPort=30050]
// env: EMU_MAC  the adapter MAC in basic_info (default A0B1C2D3E4F5); EMU_ID  its "id" (default TESTDAIKIN01)
import http from 'node:http';
import dgram from 'node:dgram';

const httpPort = Number(process.argv[2] || 47105), udpPort = Number(process.argv[3] || 30050);
const mac = process.env.EMU_MAC || 'A0B1C2D3E4F5';
const id = process.env.EMU_ID ?? 'TESTDAIKIN01'; // basic_info "id"
const st = { pow: '0', mode: '3', stemp: '22.0', shum: '0', f_rate: 'A', f_dir: '0' };
const ts = () => new Date().toISOString();
const log = (...a) => console.log(ts(), ...a);
const enc = (s) => [...Buffer.from(s)].map((b) => '%' + b.toString(16).padStart(2, '0')).join('');

const basic = () => `ret=OK,type=aircon,reg=eu,dst=1,ver=1_2_51,rev=D3A0C9F,pow=${st.pow},err=0,location=0,name=${enc('TEST Daikin')},icon=0,method=home only,port=30050,id=${id},pw=,lpw_flag=0,adp_kind=3,pv=2,cpv=2,cpv_minor=00,led=1,en_setzone=1,mac=${mac},adp_mode=run,en_hol=0,grp_name=,en_grp=0`;
const pages = {
  '/common/basic_info': basic,
  '/aircon/get_control_info': () => `ret=OK,pow=${st.pow},mode=${st.mode},adv=,stemp=${st.stemp},shum=${st.shum},dt1=25.0,dt2=M,dt3=22.0,dt4=25.0,dt5=25.0,dt7=25.0,dh1=AUTO,dh2=50,dh3=0,dh4=0,dh5=0,dh7=AUTO,dhh=50,b_mode=${st.mode},b_stemp=${st.stemp},b_shum=0,alert=255,f_rate=${st.f_rate},f_dir=${st.f_dir},b_f_rate=${st.f_rate},b_f_dir=${st.f_dir},dfr1=5,dfr2=5,dfr3=5,dfr4=A,dfr5=A,dfr6=5,dfr7=5,dfrh=5,dfd1=0,dfd2=0,dfd3=0,dfd4=0,dfd5=0,dfd6=0,dfd7=0,dfdh=0`,
  '/aircon/get_sensor_info': () => 'ret=OK,htemp=23.5,hhum=-,otemp=4.0,err=0,cmpfreq=0',
  '/aircon/get_model_info': () => 'ret=OK,model=0AB9,type=N,pv=2,cpv=2,cpv_minor=00,mid=NA,humd=0,s_humd=0,acled=0,land=0,elec=0,temp=1,temp_rng=0,m_dtct=1,ac_dst=--,disp_dry=0,dmnd=0,en_scdltmr=1,en_frate=1,en_fdir=1,s_fdir=3,en_rtemp_a=0,en_spmode=0,en_ipw_sep=0,en_mompow=0',
  '/common/get_remote_method': () => 'ret=OK,method=home only,notice_ip_int=3600,notice_sync_int=60',
  '/aircon/get_week_power': () => 'ret=OK,today_runtime=0,datas=0/0/0/0/0/0/0',
};

http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    log(`http ${req.socket.remoteAddress} ${req.method} ${req.url}${body ? ' body ' + JSON.stringify(body) : ''} headers ${JSON.stringify(req.headers)}`);
    let out;
    if (u.pathname === '/aircon/set_control_info') {
      for (const k of Object.keys(st)) if (u.searchParams.has(k)) st[k] = u.searchParams.get(k);
      out = 'ret=OK,adv=';
    } else if (pages[u.pathname]) out = pages[u.pathname]();
    else out = 'ret=PARAM NG';
    log(`http -> ${out.slice(0, 160)}${out.length > 160 ? '…' : ''}`);
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(out);
  });
}).listen(httpPort, () => log(`HTTP listening on ${httpPort}`));

const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
udp.on('message', (b, r) => {
  log(`udp ${r.address}:${r.port} <- ${JSON.stringify(b.toString('latin1'))}`);
  if (/DAIKIN_UDP/.test(b.toString('latin1'))) { udp.send(basic(), r.port, r.address); log(`udp -> basic_info to ${r.address}:${r.port}`); }
});
udp.on('error', (e) => log(`udp error ${e.message}`));
udp.bind(udpPort, () => { udp.setBroadcast(true); log(`UDP listening on ${udpPort}`); });
