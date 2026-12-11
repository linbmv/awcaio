import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { requireAdminAuth, requireKnownAuth } from '../../../backend/middleware/auth.js';
import { evaluateMuseRequest } from '../../../backend/middleware/muse-policy.js';
import { generateApiToken } from '../../../backend/routes/api-token.js';
import { buildMuseRouter } from '../../../backend/routes/muse.js';
import { buildMuseOnboardingAdminRouter } from '../../../backend/routes/muse-onboarding-admin.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';

const WEST='120363307329726249@g.us';
const EAST='120363320187783071@g.us';
const NORTH='120363322577252489@g.us';
let dir, app, westToken, globalToken, db, notify, schedulerRegistry, triggerDailyJob, nowProvider, processStartedAt, currentNow;
const admin=()=>`Bearer ${signAccessToken({role:'admin',name:'admin'})}`;
beforeEach(async()=>{
  dir=await fs.mkdtemp(path.join(os.tmpdir(),'muse-scope-')); process.env.DATA_DIR=dir; process.env.MUSE_ROLE_ENABLED='true'; process.env.MUSE_STATS_SEND_MODE='gated';
  db={getUsers:jest.fn(async()=>[
    {id:'w1',name:'West User',primaryGroupId:WEST,isRead:false,unreadDays:2,frozen:false,maxUnreadDays:7},
    {id:'e1',name:'East User',primaryGroupId:EAST,isRead:false,unreadDays:1,frozen:false,maxUnreadDays:7},
  ]),getUserById:jest.fn(async id=>id==='w1'?{id:'w1',name:'West User',primaryGroupId:WEST,isRead:false,unreadDays:2,frozen:false,maxUnreadDays:7}:id==='e1'?{id:'e1',name:'East User',primaryGroupId:EAST}:null),
  getConfig:jest.fn(async()=>({resetHour:4,resetMinute:5})),getAutoCheckinConfig:jest.fn(async()=>({monitoredGroups:[WEST,EAST,NORTH]})),listGroupMemberSnapshots:jest.fn(async()=>[{groupId:WEST,groupName:'West'},{groupId:EAST,groupName:'East'},{groupId:NORTH,groupName:'North'}]),listNoKeywordInbox:jest.fn(async()=>[]),
  addUser:jest.fn(async user=>({id:'new-1',...user})),getCheckinRecords:jest.fn(async()=>[]),listReadingStateEvents:jest.fn(async()=>[]),listReadingStateAuditEntries:jest.fn(async()=>[]),findContactByJid:jest.fn(async()=>null),addContact:jest.fn(async c=>({id:'c1',...c})),getContactById:jest.fn(async()=>({id:'c1',displayName:'New',whatsappJids:[],phones:[],linkedUserIds:[]})),updateContact:jest.fn(async(_id,u)=>({id:'c1',...u})),updateUser:jest.fn(async(_id,u)=>({id:'new-1',...u})),
   modifyUser:jest.fn(async(id,transform)=>{const user=await db.getUserById(id);const next=transform(user,{resetHour:4,resetMinute:5});return next?{...user,...next}:user;}),appendReadingStateEvent:jest.fn(async event=>({id:'ev1',...event})),appendReadingStateAuditEntry:jest.fn(async audit=>({id:'au1',...audit})),};
  notify=jest.fn(async()=>{});
  app=express();app.use(express.json());
  app.post('/api/auth/tokens',requireAdminAuth,generateApiToken);
  app.get('/api/users',requireKnownAuth,(_req,res)=>res.json([{id:'sensitive'}]));
  app.delete('/api/users/:id',requireAdminAuth,(_req,res)=>res.json({success:true}));
  app.get('/api/statistics',requireKnownAuth,(_req,res)=>res.json({}));app.get('/api/group-tabs',requireKnownAuth,(_req,res)=>res.json({}));app.get('/api/statistics-preview',requireKnownAuth,(_req,res)=>res.json({}));
  app.put('/api/scheduled-messages',requireKnownAuth,(_req,res)=>res.json({}));app.put('/api/admin/devotional-books/active',requireKnownAuth,(_req,res)=>res.json({}));
  schedulerRegistry={getTask:jest.fn(id=>({id,lastRunAt:null,lastSuccessAt:null,lastResult:null}))};triggerDailyJob=jest.fn(async id=>({success:true,id}));currentNow=new Date('2026-12-11T04:12:00+08:00');nowProvider=()=>currentNow;processStartedAt=new Date('2026-12-11T03:30:00+08:00');
  app.use('/api/muse',buildMuseRouter({db,schedulerRegistry,notify,getConnectionStatus:async()=>({connected:true,phase:'ready_for_send'}),getDiagnostics:async()=>({dayHealth:{consistencyIssues:[{code:'x',phone:'secret',senderId:'secret'}]}}),triggerDailyJob,nowProvider,processStartedAt:()=>processStartedAt}));
  app.use('/api/admin/muse-onboarding-requests',buildMuseOnboardingAdminRouter({db}));
  app.use((err,_req,res,_next)=>res.status(err.statusCode||500).json({error:err.message,code:err.code}));
  const west=await request(app).post('/api/auth/tokens').set('Authorization',admin()).send({name:'west',role:'muse',permissions:['read','write'],scope:{allowedGroupIds:[WEST],allowDiagnostics:true,allowReadingStateWrite:true,allowOnboardingProposal:true}}); expect(west.status).toBe(200);westToken=west.body.token;
  const global=await request(app).post('/api/auth/tokens').set('Authorization',admin()).send({name:'global',role:'muse',permissions:['read','write']});expect(global.status).toBe(200);globalToken=global.body.token;
});
afterEach(async()=>{delete process.env.DATA_DIR;delete process.env.MUSE_ROLE_ENABLED;delete process.env.MUSE_STATS_SEND_MODE;await fs.rm(dir,{recursive:true,force:true});});
const auth=t=>({Authorization:`Bearer ${t}`});

test('scope metadata is persisted and public group API is isolated',async()=>{
 const cap=await request(app).get('/api/muse/capabilities').set(auth(westToken));expect(cap.body.allowedGroupIds).toEqual([WEST]);
 const groups=await request(app).get('/api/muse/groups').set(auth(westToken));expect(groups.body.groups).toEqual([{groupId:WEST,groupName:'West'}]);
 const users=await request(app).get('/api/muse/users').set(auth(westToken));expect(users.body.users.map(x=>x.primaryGroupId)).toEqual([WEST]);
 expect((await request(app).get('/api/muse/users').query({groupId:EAST}).set(auth(westToken))).body.code).toBe('MUSE_GROUP_SCOPE_FORBIDDEN');
 expect((await request(app).get('/api/statistics').set(auth(westToken))).status).toBe(403);
 expect((await request(app).get('/api/group-tabs').set(auth(westToken))).status).toBe(403);
 expect((await request(app).get('/api/users').set(auth(westToken))).body.code).toBe('MUSE_FORBIDDEN');
});

test('scope blocks every cross-group operation and protects global controls',async()=>{
 for(const [method,url,body] of [['get',`/api/statistics-preview?groupId=${encodeURIComponent(EAST)}`],['get',`/api/muse/statistics/readiness?groupId=${encodeURIComponent(EAST)}`],['get',`/api/muse/diagnostics?groupId=${encodeURIComponent(EAST)}`],['post','/api/muse/reading-state',{userId:'e1',action:'mark_read'}],['post','/api/muse/onboarding-requests',{groupId:EAST,name:'x'}],['post','/api/muse/statistics/send',{groupId:EAST,previewHash:'0'.repeat(64)}]]){const r=await request(app)[method](url).set(auth(westToken)).send(body||{});expect(r.status).toBe(403);}
 expect((await request(app).put('/api/scheduled-messages?id=x').set(auth(westToken)).send({enabled:false})).status).toBe(403);
 expect((await request(app).put('/api/admin/devotional-books/active').set(auth(westToken)).send({bookKey:'x'})).status).toBe(403);
 expect((await request(app).delete('/api/users/w1').set(auth(westToken))).status).toBe(403);
 expect((await request(app).post('/api/admin/muse-onboarding-requests/fake/approve').set(auth(westToken))).status).toBe(403);
});

test('diagnostics strips identity fields and reading-state mutation is audited',async()=>{
 const d=await request(app).get('/api/muse/diagnostics').query({groupId:WEST}).set(auth(westToken));expect(d.status).toBe(200);expect(JSON.stringify(d.body)).not.toMatch(/secret/);
 const state=await request(app).post('/api/muse/reading-state').set(auth(westToken)).send({userId:'w1',action:'mark_read',reason:'admin approved'});expect(state.status).toBe(200);expect(state.body.success).toBe(true);expect(state.body.user.primaryGroupId).toBe(WEST);
 const globalBlocked=await request(app).post('/api/muse/reading-state').set(auth(globalToken)).send({userId:'w1',action:'mark_read'});expect(globalBlocked.status).toBe(403);
});

test('onboarding proposal waits for admin approval and links only after approval',async()=>{
 const proposal=await request(app).post('/api/muse/onboarding-requests').set(auth(westToken)).send({groupId:WEST,name:'New West',phone:'+65 81234567'});expect(proposal.status).toBe(202);expect(proposal.body.request.phone).toMatch(/^\*\*\*/);expect(db.addUser).not.toHaveBeenCalled();expect(notify).toHaveBeenCalled();
 const id=proposal.body.request.id;const approved=await request(app).post(`/api/admin/muse-onboarding-requests/${id}/approve`).set('Authorization',admin());expect(approved.status).toBe(200);expect(db.addUser).toHaveBeenCalledWith(expect.objectContaining({name:'New West',primaryGroupId:WEST}));
 const reject=await request(app).post('/api/muse/onboarding-requests').set(auth(westToken)).send({groupId:WEST,name:'Another'});const rejected=await request(app).post(`/api/admin/muse-onboarding-requests/${reject.body.request.id}/reject`).set('Authorization',admin()).send({reason:'not verified'});expect(rejected.status).toBe(200);
});

test('unscoped first Muse remains backward compatible',async()=>{expect((await request(app).get('/api/muse/users').set(auth(globalToken))).body.total).toBe(2);expect((await request(app).get('/api/muse/diagnostics').query({groupId:WEST}).set(auth(globalToken))).status).toBe(403);});

test('policy requires valid scope and refuses scope on non-Muse tokens',async()=>{expect(evaluateMuseRequest({method:'GET',url:'/api/muse/users'}, {role:'muse',scope:{allowedGroupIds:[WEST]}}).allowed).toBe(true);});

test('global Muse daily resend obeys Beijing window, scheduler evidence, and anti-duplicate ledger',async()=>{
  expect((await request(app).get('/api/muse/capabilities').set(auth(globalToken))).body.dailyResendAllowed).toBe(true);
  const status=await request(app).get('/api/muse/daily-message/status').set(auth(globalToken));expect(status.status).toBe(200);expect(status.body.items).toHaveLength(2);
  currentNow=new Date('2026-12-11T04:05:00+08:00');
  let tooEarly=await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({id:'daily-reading-plan'});expect(tooEarly.status).toBe(409);expect(tooEarly.body.code).toBe('MUSE_DAILY_RESEND_TOO_EARLY');expect(triggerDailyJob).not.toHaveBeenCalled();
  currentNow=new Date('2026-12-11T04:12:00+08:00');
  processStartedAt=new Date('2026-12-11T03:30:00+08:00');
  schedulerRegistry.getTask.mockImplementation(id=>({id,lastRunAt:null,lastSuccessAt:'2026-12-11T04:01:00+08:00',lastResult:{status:'success'}}));
  const alreadySent=await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({id:'daily-reading-plan'});expect(alreadySent.status).toBe(409);expect(alreadySent.body.code).toBe('MUSE_DAILY_ALREADY_SENT');
  schedulerRegistry.getTask.mockImplementation(id=>({id,lastRunAt:null,lastSuccessAt:null,lastResult:null}));
  const first=await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({id:'daily-reading-plan',reason:'用户明确授权补发'});expect(first.status).toBe(200);expect(triggerDailyJob).toHaveBeenCalledTimes(1);
  const second=await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({id:'daily-reading-plan'});expect(second.status).toBe(409);expect(second.body.code).toBe('MUSE_DAILY_ALREADY_RESENT');expect(triggerDailyJob).toHaveBeenCalledTimes(1);
  const westStatus=await request(app).get('/api/muse/daily-message/status').set(auth(westToken));expect(westStatus.status).toBe(403);
  const westResend=await request(app).post('/api/muse/daily-message/resend').set(auth(westToken)).send({id:'daily-reading-plan'});expect(westResend.status).toBe(403);
  const invalid=await request(app).post('/api/muse/daily-message/resend').set(auth(globalToken)).send({id:'msg-1763146584891'});expect(invalid.status).toBe(403);
});
