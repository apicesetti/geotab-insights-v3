// Grupos con que se guardan los registros del add-in: dentro del alcance de quien guarda
// (MyGeotab rechaza "AddInData is outside user scope").
const vm=require("vm"),fs=require("fs"),assert=require("assert");
const repo=require("path").join(__dirname, "..");
const ctx={console,Date,Math,JSON};ctx.window=ctx;vm.createContext(ctx);
for(const f of ["util","storage"]) vm.runInContext(fs.readFileSync(repo+"/static/js/core/"+f+".js","utf8"),ctx);
const GI=ctx.GI;
// empresa > A > A1, A2 ; empresa > B
const groups=[{id:"GroupCompanyId",children:[{id:"A"},{id:"B"}]},{id:"A",children:[{id:"A1"},{id:"A2"}]},{id:"B",children:[]},{id:"A1",children:[]},{id:"A2",children:[]}];
const users=[{name:"admin",id:"u0",companyGroups:[{id:"GroupCompanyId"}]},{name:"sala",id:"u1",companyGroups:[{id:"A"}]},{name:"x",id:"u2",companyGroups:[{id:"A1"}]},{name:"y",id:"u3",companyGroups:[{id:"B"}]}];
const api={call:async(m,p)=>p.typeName==="Group"?groups:p.search&&p.search.name?users.filter(u=>u.name===p.search.name):users};
(async()=>{
  GI._mgSession={userName:"sala"};
  const g=(await GI.shareGroups(api)).map(x=>x.id).sort().join();
  console.log("usuario limitado:",g); assert.strictEqual(g,"A1");
  GI._mgSession={userName:"admin"};
  // otro contexto para no reutilizar la caché del usuario anterior
  const c2={console,Date,Math,JSON};c2.window=c2;vm.createContext(c2);
  for(const f of ["util","storage"]) vm.runInContext(fs.readFileSync(repo+"/static/js/core/"+f+".js","utf8"),c2);
  c2.GI._mgSession={userName:"admin"};
  const g2=(await c2.GI.shareGroups(api)).map(x=>x.id).sort().join();
  console.log("administrador:",g2); assert.strictEqual(g2,"A1,B");
  console.log("ok alcance");
})().catch(e=>{console.error(e);process.exit(1)});
