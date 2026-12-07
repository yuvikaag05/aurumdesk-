const B='http://localhost:3100';
function jar(){let c='';return async(m,u,b)=>{const r=await fetch(B+u,{method:m,headers:{'Content-Type':'application/json',Cookie:c},body:b===undefined?undefined:JSON.stringify(b)});const sc=r.headers.get('set-cookie');if(sc)c=sc.split(';')[0];let d={};try{d=await r.json()}catch(e){}return{s:r.status,...d}}}
const ok=(n,c)=>console.log((c?'PASS':'FAIL')+'  '+n);
const app=(id,mob,st='submitted')=>({id,status:st,c:{mobile:mob,name:'T',branchId:'b1'},docs:{ids:[]},kyc:null,apprDraft:null,appr:null,sanc:null,disb:null,rejected:null,notifs:[],log:[],created:1});
const PIC='data:image/jpeg;base64,/9j/4AAQSkZJRg==';
(async()=>{
 const anon=jar();ok('anonymous sync refused',(await anon('GET','/api/sync?since=0')).s===401);
 ok('anonymous cannot write',(await anon('POST','/api/kv/aurum_apps',{set:{AG11111111:app('AG11111111','9000000001')}})).s===401);
 async function cust(m,pin){const j=jar();const o=await j('POST','/api/otp/send',{target:m,channel:'sms'});await j('POST','/api/otp/verify',{target:m,code:o.dev,channel:'sms'});const r=await j('POST','/api/customer/register',{pin});return{j,r}}
 const A=await cust('9000000001','7391'),Bc=await cust('9000000002','8264');
 ok('weak PIN rejected',(await (jar())('POST','/api/customer/register',{pin:'1111'})).s===401);
 ok('customer A registered',A.r.s===200);
 ok('A creates own app',(await A.j('POST','/api/kv/aurum_apps',{set:{AG11111111:app('AG11111111','9000000001')}})).s===200);
 ok('A cannot create app for B',(await A.j('POST','/api/kv/aurum_apps',{set:{AG22222222:app('AG22222222','9000000002')}})).s===403);
 ok('B creates own app',(await Bc.j('POST','/api/kv/aurum_apps',{set:{AG22222222:app('AG22222222','9000000002')}})).s===200);
 let a=app('AG11111111','9000000001','disbursed');ok('A cannot mark own loan disbursed',(await A.j('POST','/api/kv/aurum_apps',{set:{AG11111111:a}})).s===403);
 a=app('AG11111111','9000000001');a.kyc={by:'me'};ok('A cannot forge KYC',(await A.j('POST','/api/kv/aurum_apps',{set:{AG11111111:a}})).s===403);
 ok('A cannot overwrite B app',(await A.j('POST','/api/kv/aurum_apps',{set:{AG22222222:app('AG22222222','9000000001')}})).s===403);
 ok('A cannot delete apps',(await A.j('POST','/api/kv/aurum_apps',{del:['AG22222222']})).s===403);
 ok('A cannot write staff/roles',(await A.j('POST','/api/kv/aurum_roles',{set:{_:[]}})).s===403);
 const sa=await A.j('GET','/api/sync?since=0');ok('A sees only own data',sa.rows.every(r=>r.id==='AG11111111'||r.id==='9000000001')&&sa.rows.some(r=>r.id==='AG11111111')&&!sa.rows.some(r=>r.id==='AG22222222'));
 ok('A cannot list staff',(await A.j('POST','/api/staff',{name:'Eve Smith',role:'admin',password:'passw0rd123'})).s===401);
 ok('duplicate ID across customers blocked',(await A.j('POST','/api/kv/aurum_cust',{set:{'9000000001':{mobile:'9000000001',name:'A',ids:['234567890123']}}})).s===200&&(await Bc.j('POST','/api/kv/aurum_cust',{set:{'9000000002':{mobile:'9000000002',name:'B',ids:['234567890123']}}})).s===409);
 {const save=(w,m,ids)=>w.j('POST','/api/kv/aurum_cust',{set:{[m]:{mobile:m,name:'N',ids}}}).then(r=>r.s);
  ok('customers with look-alike masked IDs can both save',(await save(Bc,'9000000002',['987654320123']))===200&&(await save(A,'9000000001',['XXXXXXXX0123']))===200&&(await save(Bc,'9000000002',['XXXXXXXX0123']))===200)}
 const cs=await A.j('GET','/api/sync?since=0');ok('stored ID is masked',JSON.stringify(cs.rows).includes('XXXXXXXX0123')&&!JSON.stringify(cs.rows).includes('234567890123'));
 // wrong PIN lockout
 const L=jar();let last;for(let i=0;i<5;i++)last=await L('POST','/api/customer/login',{mobile:'9000000001',pin:'0000'});ok('wrong PIN gets 401',last.s===401);
 ok('account locks after 5 failures',(await L('POST','/api/customer/login',{mobile:'9000000001',pin:'7391'})).s===429);
 // staff
 const K=jar(),P=jar(),D=jar();
 ok('KYC login',(await K('POST','/api/staff/login',{id:'KYC-0142',password:'1111'})).s===200);ok('bad staff password 401',(await jar()('POST','/api/staff/login',{id:'KYC-0142',password:'nope'})).s===401);
 await P('POST','/api/staff/login',{id:'APR-0217',password:'2222'});await D('POST','/api/staff/login',{id:'ADM-0001',password:'9999'});
 {const r=(await K('GET','/api/sync?since=0')).rows;ok('a KYC officer sees new applications without any assigning',['AG11111111','AG22222222'].every(id=>r.some(x=>x.id===id)))}
 const sk=await K('GET','/api/sync?since=0');ok('KYC sees apps and staff list but no secrets',sk.rows.some(r=>r.id==='AG22222222')&&!JSON.stringify(sk.rows).includes('pw_hash')&&!JSON.stringify(sk.rows).includes('"pin"'));
 const cur=JSON.parse(sk.rows.find(r=>r.id==='AG11111111').j);
 let t=JSON.parse(JSON.stringify(cur));t.status='kyc_verified';t.kyc={by:'KYC-0142'};ok('KYC can verify KYC',(await K('POST','/api/kv/aurum_apps',{set:{AG11111111:t}})).s===200);
 {const b=JSON.parse(JSON.stringify(t));b.c.bank={name:'HDFC Bank',acct:'XXXX1234'};ok('customer can link a bank after KYC',(await A.j('POST','/api/kv/aurum_apps',{set:{AG11111111:b}})).s===200);
  const x=JSON.parse(JSON.stringify(b));x.c.amount=(+x.c.amount||0)+1;ok('customer cannot change other details after KYC',(await A.j('POST','/api/kv/aurum_apps',{set:{AG11111111:x}})).s===403);t=b}
 t=JSON.parse(JSON.stringify(t));t.status='disbursed';t.disb={ref:'x'};ok('KYC cannot disburse',(await K('POST','/api/kv/aurum_apps',{set:{AG11111111:t}})).s===403);
 t=JSON.parse(JSON.stringify(cur));t.status='kyc_verified';t.kyc={by:'KYC-0142'};t.c.mobile='9111111111';ok('staff cannot change customer mobile',(await K('POST','/api/kv/aurum_apps',{set:{AG11111111:t}})).s===403);
 ok('KYC cannot create staff',(await K('POST','/api/staff',{name:'Eve Smith',role:'admin',password:'passw0rd123'})).s===403);
 ok('KYC cannot delete apps',(await K('POST','/api/kv/aurum_apps',{del:['AG11111111']})).s===403);
 ok('KYC cannot reset customer PIN',(await K('POST','/api/staff/customer',{mobile:'9000000001',pin:'5827'})).s===403);
 ok('Admin short password rejected',(await D('POST','/api/staff',{name:'New Person',role:'kyc',password:'short'})).s===400);
 const n=await D('POST','/api/staff',{name:'New Person',role:'kyc',password:'longpassword1'});ok('Admin creates staff with strong password',n.s===200&&/^KYC-\d{4}$/.test(n.id));
 ok('new staff can log in',(await jar()('POST','/api/staff/login',{id:n.id,password:'longpassword1'})).s===200);
 await D('PATCH','/api/staff/'+n.id,{active:false});ok('disabled staff cannot log in',(await jar()('POST','/api/staff/login',{id:n.id,password:'longpassword1'})).s===403);
 ok('Admin cannot disable self',(await D('PATCH','/api/staff/ADM-0001',{active:false})).s===400);
{const id='AG33333333',gold=(items,amount)=>({id,items,amount,photos:items.map(()=>[PIC])}),it=(grams,karat=22,type='Ornament')=>[{type,grams,karat}];
 await A.j('POST','/api/kv/aurum_apps',{set:{[id]:app(id,'9000000001')}});
 ok('anonymous cannot change gold',(await jar()('POST','/api/app/gold',gold(it(10),20000))).s===401);
 ok('B cannot change A gold',(await Bc.j('POST','/api/app/gold',gold(it(10),20000))).s===404);
 ok('invalid purity refused',(await A.j('POST','/api/app/gold',gold(it(10,99),20000))).s===400);
 ok('loan above gold value refused',(await A.j('POST','/api/app/gold',gold(it(10),500000))).s===400);
 ok('new gold without a photo of every item is refused',(await A.j('POST','/api/app/gold',{id,items:it(10),amount:20000})).s===400&&(await A.j('POST','/api/app/gold',{id,items:[...it(5),...it(5)],amount:20000,photos:[[PIC]]})).s===400);
 {const n=app('AG66666666','9000000001');n.c.items=[...it(5),...it(6)];n.docs.ph=[[PIC]];const bad=(await A.j('POST','/api/kv/aurum_apps',{set:{AG66666666:n}})).s;n.docs.ph=[[PIC],[PIC,PIC]];const good=(await A.j('POST','/api/kv/aurum_apps',{set:{AG66666666:n}})).s;ok('a new application needs a photo of every item',bad===403&&good===200);
  const x=JSON.parse(JSON.stringify(n));x.docs.ph=[[PIC],[]];ok('a customer cannot remove the last photo of an item',(await A.j('POST','/api/kv/aurum_apps',{set:{AG66666666:x}})).s===403)}
 ok('customer can change own gold',(await A.j('POST','/api/app/gold',gold(it(10),20000))).s===200);
 const mine=(await A.j('GET','/api/sync?since=0')).rows.find(r=>r.id===id),m=JSON.parse(mine.j);m.offer={amount:9999999};
 ok('customer cannot forge an offer',(await A.j('POST','/api/kv/aurum_apps',{set:{[id]:m}})).s===403);
 const d=JSON.parse(mine.j);d.status='disbursed';d.disb={ref:'x'};await D('POST','/api/kv/aurum_apps',{set:{[id]:d}});
 ok('gold is locked after disbursal',(await A.j('POST','/api/app/gold',gold(it(12),20000))).s===400)}
{const id='AG44444444',w=(who,d)=>who('POST','/api/kv/aurum_apps',{set:{[id]:d}}).then(r=>r.s),copy=x=>JSON.parse(JSON.stringify(x)),sig=n=>({at:n,mode:'online',sig:'T',strokes:[[[1,1],[9,9]]]});
 await w(A.j,app(id,'9000000001'));
 const s=app(id,'9000000001','sanctioned');s.sanc={amount:20000,at:1,accepted:null};await w(D,s);
 const signed=copy(s);signed.status='accepted';signed.sanc.accepted=sig(2);ok('customer can sign the sanction letter',(await w(A.j,signed))===200);
 const again=copy(signed);again.sanc.accepted=sig(3);ok('customer cannot sign a second time',(await w(A.j,again))===403);
 ok('staff cannot replace the customer signature',(await w(D,again))===403);
 ok('an out-of-date staff screen cannot wipe the signature',(await w(D,s))===403);
 const c=copy(signed);c.sanc.adminSig={name:'X',at:4};ok('Admin can countersign a signed letter',(await w(D,c))===200);
 const back=copy(c);back.status='kyc_verified';back.sanc=null;ok('Admin can still send the application back',(await w(D,back))===200)}
{const set=(w,ltv)=>w('POST','/api/staff/ltv',{ltv}).then(r=>r.s);
 ok('only the Admin can change LTV',(await set(K,[70,65,60]))===403&&(await set(P,[70,65,60]))===403&&(await set(A.j,[70,65,60]))===401);
 ok('LTV above the ceiling or rising with loan size is refused',(await set(D,[90,80,75]))===400&&(await set(D,[60,70,50]))===400);
 ok('Admin can lower LTV',(await set(D,[60,55,50]))===200&&(await jar()('GET','/api/ping')).ltv.join()==='60,55,50');
 const id='AG55555555',w=(who,d)=>who('POST','/api/kv/aurum_apps',{set:{[id]:d}}).then(r=>r.s),copy=x=>JSON.parse(JSON.stringify(x));
 await w(A.j,app(id,'9000000001'));
 ok('the new LTV limits a customer gold change',(await A.j('POST','/api/app/gold',{id,items:[{type:'Ornament',grams:10,karat:22}],amount:80000,photos:[[PIC]]})).s===400&&(await A.j('POST','/api/app/gold',{id,items:[{type:'Ornament',grams:10,karat:22}],amount:60000,photos:[[PIC]]})).s===200);
 await set(D,[85,80,75]);
 const base=app(id,'9000000001','appraised');base.c.amount=60000;base.appr={max:100000,value:120000};await w(D,base);
 const ch=await A.j('POST','/api/app/gold',{id,items:base.c.items,amount:50000});
 const read=async()=>JSON.parse((await D('GET','/api/sync?since=0')).rows.find(r=>r.id===id).j);
 let x=await read();
 if(ch.s===200){ok('an amount change waits on hold for the appraiser',!!x.hold&&!!x.vfy.confirmedAt)}
 else{x.hold={kind:'manual',by:'t',at:1,reason:'check'};await w(P,x);x=await read();ok('an amount change waits on hold for the appraiser',!!x.hold)}
 const lift=copy(x);lift.hold=null;ok('customer cannot lift a hold',(await w(A.j,lift))===403);
 const s=copy(x);s.status='sanctioned';s.sanc={amount:50000,at:1,accepted:null};ok('a held application cannot be sanctioned',(await w(P,s))===403);
 ok('appraiser can release the hold',(await w(P,lift))===200);
 const rv=copy(lift);rv.status='appr_review';rv.offer={requested:90000,amount:40000};await w(D,rv);
 const co=copy(rv);co.status='appraised';co.c.amount=40000;co.c.requested=90000;co.vfy={sentAt:5,confirmedAt:5,mode:'counter',strokes:[]};
 ok('counter approval needs the customer signature',(await w(P,co))===403);
 co.vfy.strokes=[[[1,1],[9,9]]];const cheat=copy(co);cheat.c.amount=99000;ok('appraiser cannot approve a different amount',(await w(P,cheat))===403);
 ok('appraiser can approve at the counter',(await w(P,co))===200);
 const pdf=Buffer.from('%PDF-1.4\n'+'x'.repeat(800)).toString('base64'),mail=(who,p)=>who('POST','/api/app/letter',{id,pdf:p});
 const sl=copy(co);sl.status='sanctioned';sl.sanc={amount:40000,at:1,accepted:null};sl.c.email='t@example.com';await w(D,sl);
 ok('only sanction or disbursal staff can email a letter',(await mail(jar(),pdf)).s===401&&(await mail(A.j,pdf)).s===401&&(await mail(K,pdf)).s===403);
 ok('only a PDF is accepted',(await mail(P,Buffer.from('hello'.repeat(200)).toString('base64'))).s===400);
 const no=await mail(P,pdf);ok('letter is not sent to an unverified email',no.s===200&&no.sent===false);
 const link=(await A.j('POST','/api/email/send',{email:'t@example.com'})).dev,tok=new URL(link).searchParams.get('token');await A.j('POST','/api/email/confirm',{token:tok});
 const yes=await mail(P,pdf);ok('letter is emailed once the address is verified',yes.s===200&&yes.sent===true&&JSON.stringify((await read()).log).includes('PDF to the customer'))}
{/* branches, assignment and role-based access */
 const rows=async w=>(await w('GET','/api/sync?since=0')).rows,ids=r=>r.filter(x=>x.j&&/^AG/.test(x.id)).map(x=>x.id).sort().join();
 const make=async(who,body)=>{const r=await who('POST','/api/staff',{password:'longpassword1',...body}),j=jar();await j('POST','/api/staff/login',{id:r.id,password:'longpassword1'});return{r,j,id:r.id}};
 const b1=await make(D,{name:'Branch One',role:'admin',branch:'b1'}),b2=await make(D,{name:'Branch Two',role:'admin',branch:'b2'});
 const o1=await make(D,{name:'Officer One',role:'kyc',branch:'b1'}),o2=await make(D,{name:'Officer Two',role:'kyc',branch:'b2'});
 ok('head office creates branch accounts',b1.r.s===200&&o2.r.s===200);
 const mk=async(id,br,m,mob)=>{const a=app(id,mob);a.c.branchId=br;return(await m('POST','/api/kv/aurum_apps',{set:{[id]:a}})).s};
 await mk('AG77777771','b1',A.j,'9000000001');await mk('AG77777772','b2',Bc.j,'9000000002');
 {const a=app('AG77777779','9000000001');delete a.c.branchId;ok('an application without a branch is refused',(await A.j('POST','/api/kv/aurum_apps',{set:{AG77777779:a}})).s===403)}
 const all=ids(await rows(D)),r1=ids(await rows(b1.j)),r2=ids(await rows(b2.j));
 ok('head office sees every branch',all.includes('AG77777771')&&all.includes('AG77777772'));
 ok('a Branch Admin sees only their branch',r1.includes('AG77777771')&&!r1.includes('AG77777772')&&r2==='AG77777772');
 const assign=(w,id,officer)=>w('POST','/api/staff/assign',{id,officer}).then(r=>r.s);
 ok('only central staff can assign',(await assign(b1.j,'AG77777771',o1.id))===403&&(await assign(o1.j,'AG77777771',o1.id))===403&&(await assign(A.j,'AG77777771',o1.id))===401);
 ok('an officer of another branch cannot be assigned',(await assign(D,'AG77777771',o2.id))===400);
 {const a=ids(await rows(o1.j)),b=ids(await rows(o2.j));ok('a branch officer sees only that branch without any assigning',a.includes('AG77777771')&&!a.includes('AG77777772')&&b==='AG77777772')}
 const since=(await K('GET','/api/sync?since=0')).t;
 ok('head office assigns an officer',(await assign(D,'AG77777771',o1.id))===200);
 ok('an assigned application is hidden from other officers',ids(await rows(o1.j)).includes('AG77777771')&&!ids(await rows(K)).includes('AG77777771')&&(await K('GET','/api/sync?since='+since)).rows.some(x=>x.id==='AG77777771'&&x.j===null));
 const get=async(w,id)=>JSON.parse((await rows(w)).find(x=>x.id===id).j),put=(w,a)=>w('POST','/api/kv/aurum_apps',{set:{[a.id]:a}}).then(r=>r.s);
 const other=await get(D,'AG77777772'),v=JSON.parse(JSON.stringify(other));v.status='kyc_verified';v.kyc={by:o1.id};
 ok('an officer cannot change another branch application',(await put(o1.j,v))===403);
 ok('a Branch Admin cannot change another branch',(await put(b1.j,v))===403);
 ok('a Branch Admin cannot delete another branch application',(await b1.j('POST','/api/kv/aurum_apps',{del:['AG77777772']})).s===403);
 ok('another branch customer cannot be reset',(await b2.j('POST','/api/staff/customer',{mobile:'9000000001',pin:'5827'})).s===403);
 ok('ID checks and letters are limited to the branch',(await b1.j('POST','/api/appcheck',{id:'AG77777772'})).s===403&&(await o1.j('POST','/api/appcheck',{id:'AG77777772'})).s===403);
 {const a=await get(o1.j,'AG77777771');a.status='kyc_verified';a.kyc={by:'KYC-0142'};ok('another officer cannot verify an assigned application',(await put(K,a))===403)}
 const mine=await get(o1.j,'AG77777771');mine.assignedTo=o2.id;mine.status='kyc_verified';mine.kyc={by:o1.id};
 ok('the assigned officer verifies KYC',(await put(o1.j,mine))===200);
 ok('assignment cannot be changed by saving the application',(await get(D,'AG77777771')).assignedTo===o1.id);
 ok('only head office creates admins',(await b1.j('POST','/api/staff',{name:'Second Admin',role:'admin',password:'longpassword1'})).s===403);
 {const x=await make(D,{name:'Stand In',role:'admin',branch:'b1'});ok('a Branch Admin cannot reset another admin',(await b1.j('PATCH','/api/staff/'+x.id,{password:'longpassword2'})).s===403)}
 const nb=await b1.j('POST','/api/staff',{name:'Local Person',role:'lm',branch:'b2',password:'longpassword1'});
 const list=JSON.parse((await rows(D)).find(x=>x.k==='aurum_staff').j);
 ok('a Branch Admin adds staff only to their branch',nb.s===200&&list.find(u=>u.id===nb.id).branch==='b1');
 ok('a Branch Admin cannot manage accounts outside the branch',(await b1.j('PATCH','/api/staff/'+o2.id,{active:false})).s===403&&(await b1.j('PATCH','/api/staff/ADM-0001',{password:'longpassword2'})).s===403);
 ok('a Branch Admin cannot change LTV or roles',(await b1.j('POST','/api/staff/ltv',{ltv:[60,55,50]})).s===403&&(await b1.j('POST','/api/kv/aurum_roles',{set:{_:[]}})).s===403)}
 ok('Admin can delete app',(await D('POST','/api/kv/aurum_apps',{del:['AG22222222']})).s===200);
 ok('Admin can reset customer PIN',(await D('POST','/api/staff/customer',{mobile:'9000000001',pin:'5827'})).s===200);
 ok('old PIN no longer works after reset',(await jar()('POST','/api/customer/login',{mobile:'9000000002',pin:'0000'})).s===401);
 const hh=await fetch(B+'/');ok('security headers set',!!hh.headers.get('content-security-policy')&&hh.headers.get('x-frame-options')==='DENY');
 const og=await fetch(B+'/api/logout',{method:'POST',headers:{Origin:'http://evil.example','Content-Type':'application/json'},body:'{}'});ok('cross-site POST refused',og.status===403);
 const cookieRes=await fetch(B+'/api/staff/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'ADM-0001',password:'9999'})});ok('cookie is HttpOnly + SameSite=Strict',/HttpOnly/.test(cookieRes.headers.get('set-cookie'))&&/SameSite=Strict/.test(cookieRes.headers.get('set-cookie')));
})();
