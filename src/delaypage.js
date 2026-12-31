// /github-actions-cron-delay: live chart of how late GitHub Actions scheduled runs start.
// Data: github.com/unitwakes/cron-latency (a probe workflow at :00 :07 :17 :30 :47 every hour appends one CSV row per run).
// Rendering is client-side (raw.githubusercontent.com allows CORS), so the Worker stays far under its CPU limit.
import { layout } from "./pages.js";

export const DELAY_PATH = "/github-actions-cron-delay";

const STYLE = `<style>
.hero{display:flex;gap:12px;flex-wrap:wrap;margin:1em 0}.tile{background:#161b22;border-radius:8px;padding:12px 16px;min-width:150px}
.tile b{display:block;font-size:1.8em;color:#e6edf3;font-variant-numeric:tabular-nums}.tile span{color:#8b949e;font-size:.85em}
svg text{fill:#8b949e;font:12px system-ui,sans-serif}svg .v{fill:#e6edf3}
.legend{display:flex;gap:10px;flex-wrap:wrap;font-size:.85em;color:#8b949e;margin:.4em 0}.legend i{display:inline-block;width:14px;height:14px;border-radius:3px;vertical-align:-2px;margin-right:4px}
#tip{position:fixed;pointer-events:none;background:#161b22;border:1px solid #30363d;border-radius:6px;padding:6px 9px;font-size:13px;display:none;z-index:9}
.cell:hover,.bar:hover{stroke:#e6edf3;stroke-width:1.5}
</style>`;

// Sequential ramp, one hue, dim -> bright on the dark surface (more delay = more ink).
const BUCKETS = [[3, "#12301c"], [6, "#1a5a30"], [10, "#238636"], [20, "#3fb950"], [Infinity, "#aff5b4"]];

const SCRIPT = `<script>
(function(){
var MIN=[0,7,17,30,47], BK=${JSON.stringify(BUCKETS.map(b => [b[0] === Infinity ? 1e9 : b[0], b[1]]))};
var $=function(id){return document.getElementById(id)}, tip=$("tip");
function med(a){if(!a.length)return null;a=a.slice().sort(function(x,y){return x-y});var m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2}
function f1(x){return x==null?"–":x.toFixed(1)}
function col(v){for(var i=0;i<BK.length;i++)if(v<BK[i][0])return BK[i][1];return BK[BK.length-1][1]}
function hover(el,html){el.addEventListener("mousemove",function(e){tip.innerHTML=html;tip.style.display="block";tip.style.left=(e.clientX+14)+"px";tip.style.top=(e.clientY+10)+"px"});el.addEventListener("mouseleave",function(){tip.style.display="none"})}
function month(d){return d.toISOString().slice(0,7)}
var now=new Date(), prev=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-1,1));
var base="https://raw.githubusercontent.com/unitwakes/cron-latency/main/data/";
Promise.all([month(prev),month(now)].map(function(m){return fetch(base+m+".csv",{cache:"no-store"}).then(function(r){return r.ok?r.text():""}).catch(function(){return ""})})).then(function(txts){
  var rows=[];
  txts.forEach(function(t){t.split("\\n").slice(1).forEach(function(l){var c=l.split(",");if(c.length<7)return;
    var n=new Date(c[0].replace("Z",":00Z"));if(isNaN(n))return;rows.push({n:n,min:+c[1],d:+c[3]/60,step:+c[4],id:c[5],att:+c[6]})})});
  rows.sort(function(a,b){return a.n-b.n});
  if(!rows.length){$("status").textContent="No runs recorded yet. The probe (v2) started on 2026-12-21; rows arrive every few minutes once GitHub starts scheduling it.";return}
  var t24=now-864e5, t7=now-7*864e5, first=rows[0].n;
  var d24=rows.filter(function(r){return r.n>=t24}), d7=rows.filter(function(r){return r.n>=t7});
  var days=Math.min(7,(now-first)/864e5);
  $("status").textContent=rows.length+" runs recorded since "+first.toISOString().slice(0,16).replace("T"," ")+" UTC. Last: "+rows[rows.length-1].n.toISOString().slice(0,16).replace("T"," ")+" UTC, "+f1(rows[rows.length-1].d)+" min late.";
  // hero tiles: last 24 h
  var h="";MIN.forEach(function(m){var v=med(d24.filter(function(r){return r.min===m}).map(function(r){return r.d}));
    h+='<div class="tile"><b>'+f1(v)+' min</b><span>median delay at :'+(m<10?"0":"")+m+', last 24 h</span></div>'});
  var mid=med(d7.filter(function(r){return r.min===0&&r.n.getUTCHours()===0}).map(function(r){return r.d}));
  h+='<div class="tile"><b>'+f1(mid)+' min</b><span>at 00:00 UTC, last 7 days</span></div>';
  $("hero").innerHTML=h;
  // bar chart: median delay per probe minute, last 7 days
  var W=640,H=230,L=44,B=34,T=24,bw=64,gap=(W-L-MIN.length*bw)/(MIN.length+1);
  var meds=MIN.map(function(m){return med(d7.filter(function(r){return r.min===m}).map(function(r){return r.d}))});
  var mx=Math.max(5,Math.ceil(Math.max.apply(null,meds.map(function(v){return v||0}))/5)*5), y=function(v){return T+(H-T-B)*(1-v/mx)};
  var s='<svg viewBox="0 0 '+W+' '+H+'" width="100%" role="img" aria-label="Median delay by scheduled minute, last 7 days">';
  for(var g=0;g<=mx;g+=mx/5){s+='<line x1="'+L+'" x2="'+W+'" y1="'+y(g)+'" y2="'+y(g)+'" stroke="#21262d"/><text x="'+(L-6)+'" y="'+(y(g)+4)+'" text-anchor="end">'+g+'</text>'}
  s+='<text x="4" y="14">min late</text>';
  MIN.forEach(function(m,i){var v=meds[i],x=L+gap+i*(bw+gap);if(v!=null){var top=y(v),hh=y(0)-top;
    s+='<path class="bar" data-i="'+i+'" d="M'+x+','+y(0)+'V'+(top+Math.min(4,hh))+'q0,-'+Math.min(4,hh)+' '+Math.min(4,hh)+',-'+Math.min(4,hh)+'H'+(x+bw-Math.min(4,hh))+'q'+Math.min(4,hh)+',0 '+Math.min(4,hh)+','+Math.min(4,hh)+'V'+y(0)+'Z" fill="#3fb950"/>';
    s+='<text class="v" x="'+(x+bw/2)+'" y="'+(top-6)+'" text-anchor="middle">'+f1(v)+'</text>'}
    s+='<text x="'+(x+bw/2)+'" y="'+(H-12)+'" text-anchor="middle">:'+(m<10?"0":"")+m+'</text>'});
  s+='</svg>';$("bars").innerHTML=s;
  [].forEach.call(document.querySelectorAll("#bars .bar"),function(el){var i=+el.getAttribute("data-i"),m=MIN[i],n=d7.filter(function(r){return r.min===m}).length;
    hover(el,"Scheduled at :"+(m<10?"0":"")+m+"<br>median "+f1(meds[i])+" min late<br>"+n+" runs, last 7 days")});
  // heatmap: minute x UTC hour, last 7 days
  var cw=24,ch=24,HL=40,HT=18,hs='<svg viewBox="0 0 '+(HL+24*cw+2)+' '+(HT+5*ch+22)+'" width="100%" role="img" aria-label="Median delay by UTC hour and minute, last 7 days">';
  var tab="<tr><th>minute</th>";for(var hr=0;hr<24;hr++){tab+="<th>"+hr+"</th>";if(hr%3===0)hs+='<text x="'+(HL+hr*cw+cw/2)+'" y="12" text-anchor="middle">'+(hr<10?"0":"")+hr+'</text>'}tab+="</tr>";
  MIN.forEach(function(m,ri){hs+='<text x="'+(HL-6)+'" y="'+(HT+ri*ch+ch/2+4)+'" text-anchor="end">:'+(m<10?"0":"")+m+'</text>';tab+="<tr><td>:"+(m<10?"0":"")+m+"</td>";
    for(var hr=0;hr<24;hr++){var xs=d7.filter(function(r){return r.min===m&&r.n.getUTCHours()===hr}).map(function(r){return r.d}),v=med(xs);
      tab+="<td>"+f1(v)+"</td>";
      hs+='<rect class="cell" data-t="'+(hr<10?"0":"")+hr+':'+(m<10?"0":"")+m+' UTC<br>'+(v==null?"no runs yet":"median "+f1(v)+" min late ("+xs.length+" runs)")+'" x="'+(HL+hr*cw+1)+'" y="'+(HT+ri*ch+1)+'" width="'+(cw-2)+'" height="'+(ch-2)+'" rx="3" fill="'+(v==null?"#0d1117":col(v))+'" stroke="'+(v==null?"#21262d":"none")+'"/>'}tab+="</tr>"});
  hs+='<text x="'+HL+'" y="'+(HT+5*ch+16)+'">UTC hour →</text></svg>';$("heat").innerHTML=hs;$("heattab").innerHTML=tab;
  [].forEach.call(document.querySelectorAll("#heat .cell"),function(el){hover(el,el.getAttribute("data-t"))});
  // daily: median + p90 per UTC day, every day loaded (this month + last)
  var byDay={};rows.forEach(function(r){var k=r.n.toISOString().slice(0,10);(byDay[k]=byDay[k]||[]).push(r.d)});
  var dk=Object.keys(byDay).sort(),today=now.toISOString().slice(0,10);
  var dd=dk.map(function(k){var xs=byDay[k].slice().sort(function(a,b){return a-b}),full=k!==today&&k!==dk[0];
    return {k:k,n:xs.length,m:med(xs),p:xs[Math.min(xs.length-1,Math.floor(.9*xs.length))],mx:xs[xs.length-1],miss:full?Math.max(0,120-xs.length):null}});
  var DW=640,DH=230,DL=44,DB=40,DT=24,dmx=Math.max(10,Math.ceil(Math.max.apply(null,dd.map(function(o){return o.p}))/15)*15);
  var dy=function(v){return DT+(DH-DT-DB)*(1-v/dmx)},slot=(DW-DL)/Math.max(1,dd.length),dbw=Math.max(3,slot*.7);
  var ds='<svg viewBox="0 0 '+DW+' '+DH+'" width="100%" role="img" aria-label="Median and 90th percentile delay per UTC day">';
  for(var g2=0;g2<=dmx;g2+=dmx/5){ds+='<line x1="'+DL+'" x2="'+DW+'" y1="'+dy(g2)+'" y2="'+dy(g2)+'" stroke="#21262d"/><text x="'+(DL-6)+'" y="'+(dy(g2)+4)+'" text-anchor="end">'+g2+'</text>'}
  ds+='<text x="4" y="14">min late</text>';
  dd.forEach(function(o,i){var x=DL+i*slot+(slot-dbw)/2,wd=new Date(o.k+"T00:00Z").getUTCDay();
    ds+='<rect class="day" data-t="'+o.k+' ('+["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][wd]+')<br>median '+f1(o.m)+' min, p90 '+f1(o.p)+', worst '+f1(o.mx)+'<br>'+o.n+' runs'+(o.miss==null?' (partial day)':', '+o.miss+' missing')+'" x="'+x+'" y="'+dy(o.p)+'" width="'+dbw+'" height="'+(dy(0)-dy(o.p))+'" rx="2" fill="'+(wd===0||wd===6?"#1f3a5f":"#26402b")+'"/>';
    ds+='<rect x="'+x+'" y="'+dy(o.m)+'" width="'+dbw+'" height="'+(dy(0)-dy(o.m))+'" rx="2" fill="'+(wd===0||wd===6?"#58a6ff":"#3fb950")+'" pointer-events="none"/>';
    if(o.miss)ds+='<text x="'+(x+dbw/2)+'" y="'+(dy(o.p)-4)+'" text-anchor="middle" fill="#f85149">-'+o.miss+'</text>';
    if(i%Math.ceil(dd.length/10)===0)ds+='<text x="'+(x+dbw/2)+'" y="'+(DH-22)+'" text-anchor="middle">'+o.k.slice(5)+'</text>'});
  ds+='<text x="'+DL+'" y="'+(DH-4)+'">UTC day → · solid = median, pale = 90th percentile, blue = weekend</text></svg>';
  $("days").innerHTML=ds;[].forEach.call(document.querySelectorAll("#days .day"),function(el){hover(el,el.getAttribute("data-t"))});
  var fullDays=dd.filter(function(o){return o.miss!=null}),totMiss=fullDays.reduce(function(a,o){return a+o.miss},0);
  $("daysnote").textContent=fullDays.length?(fullDays.length+" full days: "+totMiss+" of "+(fullDays.length*120)+" scheduled runs missing."):"";
  // missing runs: 5 expected per hour since the first full hour
  var exp=0,start=Math.max(t7,first.getTime());for(var t=Math.ceil(start/36e5)*36e5;t<now-36e5;t+=36e5)exp+=5;
  var got=d7.filter(function(r){return r.n.getTime()>=Math.ceil(start/36e5)*36e5&&r.n<now-36e5}).length;
  $("miss").textContent=exp?("Expected "+exp+" scheduled runs in the window, recorded "+got+(exp>got?" ("+(exp-got)+" missing: dropped by GitHub, or the probe failed)":"")+"."):"";
  // latest runs
  var lr="<tr><th>scheduled (UTC)</th><th>delay</th><th>job step ran after</th><th>run</th></tr>";
  rows.slice(-12).reverse().forEach(function(r){lr+="<tr><td>"+r.n.toISOString().slice(0,16).replace("T"," ")+"</td><td>"+f1(r.d)+" min</td><td>"+r.step+" s</td><td><a href=\\"https://github.com/unitwakes/cron-latency/actions/runs/"+r.id+"\\">"+r.id+"</a>"+(r.att>1?" (attempt "+r.att+")":"")+"</td></tr>"});
  $("latest").innerHTML=lr;
});
})();
</script>`;

export function delayPage() {
  const legend = BUCKETS.map((b, i) => `<span><i style="background:${b[1]}"></i>${i ? BUCKETS[i - 1][0] : 0}${b[0] === Infinity ? "+" : "–" + b[0]} min</span>`).join("");
  return layout({
    title: "How late do GitHub Actions cron jobs start? (live)",
    desc: "Live measurement of GitHub Actions scheduled-workflow delay: a probe runs at :00, :07, :17, :30 and :47 every hour and records how late GitHub started it. Median delay by minute and by UTC hour.",
    path: DELAY_PATH,
    body: `${STYLE}<h1>How late do GitHub Actions cron jobs start?</h1>
<p>Measured live. A <a href="https://github.com/unitwakes/cron-latency">probe workflow</a> is scheduled at minutes <b>:00, :07, :17, :30 and :47</b> of every hour.
Each run records when GitHub created it, compared with the minute it asked for. Same job, same repo, every minute, so the comparison is fair.</p>
<p><b>First day (pilot, 2026-12-20/21):</b> this small repo's runs came <b>35–60 minutes late at every minute</b>, :47 as late as :00. My first probe had one line per minute
(<code>47 * * * *</code>), so a run 65 minutes late was indistinguishable from one 5 minutes late. Since 2026-12-21 21:30 UTC each minute has 4 lines
(<code>47 1,5,9,13,17,21 * * *</code>…), which pins every run to its slot for delays under 4 hours. <a href="https://github.com/unitwakes/cron-latency#v1-was-wrong-pilot-data">Pilot data and details</a>.</p>
<p><b>Small repos vs big repos (2026-12-15 to 22):</b> other small repos (&le;10 stars) started a median <b>5.2 hours</b> late; the top-500 repos, 4.8 minutes, in the same week. <a href="https://unitwakes.dev/posts/small-repo-cron-tax/">The study</a>. <b><a href="/github-cron-delay-checker">Check your own repo →</a></b></p>
<p><a href="/github-cron-status"><img src="/github-cron-status.svg" alt="github cron status" height="20" style="vertical-align:middle"></a> <a href="/github-cron-status">Is GitHub cron slow right now?</a></p>
<p class="dim" id="status">Loading data from GitHub…</p>
<div class="hero" id="hero"></div>
<h2>Median delay by scheduled minute (last 7 days)</h2><div id="bars"></div>
<h2>By UTC hour (last 7 days)</h2><div id="heat"></div><div class="legend">${legend}<span>· hover a cell for the number</span></div>
<details><summary class="dim">As a table</summary><table class="mono" id="heattab"></table></details>
<h2>Every day since the probe started</h2><div id="days"></div><p class="dim" id="daysnote"></p>
<p class="dim" id="miss"></p>
<h2>Latest runs</h2><table class="mono" id="latest"></table>
<h2>What a month of other people's workflows showed</h2>
<p>Before this probe existed I measured 17,491 scheduled runs from the 500 most-starred repos (2026-11-20 to 12-20): runs at <b>00:00 UTC started a median 18.6 min late</b>,
runs at 00:01–00:20 UTC <b>26.9 min</b> (they join the midnight backlog), and in other hours :00 was 8.2 min vs 3.8 min for :41–:59.
<a href="https://unitwakes.dev/posts/how-late-do-scheduled-workflows-start/">The study</a>. So if the start time matters: stay out of the 00 UTC hour and use the second half of the previous hour (<code>47 8 * * *</code> for "9:00").
Check a workflow with the <a href="/github-actions-schedule-checker">schedule checker</a>.</p>
<p class="dim">Data: <a href="https://github.com/unitwakes/cron-latency/tree/main/data">CSV per month</a>, public. A run GitHub drops never writes a row, so missing rows count too.</p>
<div id="tip"></div>${SCRIPT}`,
  });
}
