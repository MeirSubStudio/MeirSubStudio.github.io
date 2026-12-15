// Defensive policy regression tests. Demo emulators only; no production targets or credentials.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {initializeApp, deleteApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {getFirestore, Timestamp} from 'firebase-admin/firestore';
import {seed} from './firebase-emulator.mjs';
import {packFirebase} from '../firebase-backup.js';
import {firebaseStore, signInFirebase, firebaseAdminStore, readPublicSubstudioDefaults, firebaseEmailVerified} from '../firebase-store.js';

const projectId = 'demo-substudio';
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:9099');
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8087');
const config = {projectId, apiKey:'AIza000000000000000000000000000000000000'};
const authRoot = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com';
const dbRoot = 'http://127.0.0.1:8087';
const docs = `projects/${projectId}/databases/(default)/documents`;
const signal = AbortSignal.timeout(120000);
const app = initializeApp({projectId});
const adminAuth = getAuth(app), adminDb = getFirestore(app);
const at = uid => `meirSubStudioBackupV1/${uid}`;
const atSlot = (uid, slot) => `${at(uid)}/substudioChunks/${slot}`;
const adminMarker = uid => `meirSubStudioAdminsV1/${uid}`;
const accessPath = uid => `meirSubStudioCloudAccessV1/${uid}`;
const configPath = id => `meirSubStudioConfigV1/${id}`;
const managerStore = who => firebaseAdminStore(config,who,signal,dbRoot);
const noPermission = p => assert.rejects(p,e=>e.status === 403);
const store = (account, uid = account.uid) => firebaseStore(config, uid, account.token, signal, dbRoot);
const request = (path, account, method = 'GET', body) => fetch(`${dbRoot}/v1/${docs}${path.startsWith(':') ? '' : '/'}${path}`, {
  method, signal, headers:{...(account ? {Authorization:`Bearer ${account.token}`} : {}), 'Content-Type':'application/json'},
  ...(body ? {body:JSON.stringify(body)} : {}),
});
const commit = (account, ...writes) => request(':commit',account,'POST',{writes});
const headWrite = (uid, digest, count, extras={}) => ({update:{name:`${docs}/${at(uid)}`,fields:{
  version:{integerValue:'1'}, digest:{stringValue:digest}, count:{integerValue:String(count)}, ...extras}},
  updateTransforms:[{fieldPath:'savedAt',setToServerValue:'REQUEST_TIME'}]});
const chunkWrite = (uid, index, digest, bytes) => ({update:{name:`${docs}/${atSlot(uid,index)}`,fields:{
  digest:{stringValue:digest}, data:{bytesValue:Buffer.from(bytes).toString('base64')}}}});
const denied = async response => {
  const r = await response;
  assert.equal(r.status,403,await r.text());
};

try {
  const [owner, other, manager, unverified] = await Promise.all([seed('legacy-owner'),seed('regular'),seed('synthetic-admin'),seed('unverified-admin')]);
  const ownerStore = store(owner);
  const smallText = JSON.stringify({fixture:'preexisting 1.8.30 sample'});
  const small = await packFirebase(smallText);
  const seeded = adminDb.batch();
  const legacyHead = adminDb.doc(at(owner.uid));
  seeded.set(legacyHead,{version:1,count:1,digest:small.digest,savedAt:Timestamp.now()});
  seeded.set(adminDb.doc(atSlot(owner.uid,0)),{digest:small.digest,data:Buffer.from(small.chunks[0])});
  await seeded.commit();
  const previous = await ownerStore.head();
  assert.equal(await ownerStore.get(previous),smallText);

  // A legitimately issued role token is deliberately not entitled to private data.
  await adminAuth.updateUser(manager.uid,{emailVerified:true});
  await adminAuth.setCustomUserClaims(manager.uid,{admin:true,substudioAdmin:true});
  const signedManager = await signInFirebase(config,manager.email,'local-test-pass-only-2026',signal,authRoot);
  const claims = await adminAuth.verifyIdToken(signedManager.token);
  assert.equal(claims.admin,true);
  assert.equal(claims.substudioAdmin,true);
  assert.equal(claims.email_verified,true);
  assert.equal(firebaseEmailVerified(signedManager),true);
  const management = managerStore(signedManager);
  assert.equal(await management.admin(),false,'signed claims do not appoint a manager');
  await noPermission(management.setPolicy(null,false));
  await adminDb.doc(adminMarker(manager.uid)).set({enabled:true});
  await adminDb.doc(adminMarker(unverified.uid)).set({enabled:true});
  assert.equal(await management.admin(),true);
  assert.equal(await managerStore(unverified).admin(),true);
  await noPermission(managerStore(unverified).setPolicy(null,false));
  await noPermission(managerStore(unverified).access(owner.uid));
  await noPermission(managerStore(owner).setPolicy(null,false));
  await noPermission(managerStore(owner).setAccess(owner.uid,null,'approved'));
  assert.equal(await readPublicSubstudioDefaults(config,signal,dbRoot),null);
  const publicValue = {assPreset:'april',batchSize:50,autoFollow:false};
  await noPermission(managerStore(owner).setDefaults(null,publicValue));
  await noPermission(managerStore(unverified).setDefaults(null,publicValue));
  await management.setDefaults(null,publicValue);
  assert.deepEqual((await readPublicSubstudioDefaults(config,signal,dbRoot)).value,publicValue);
  await assert.rejects(management.setDefaults(null,publicValue),e=>[400,409,412].includes(e.status));
  await denied(request('meirSubStudioConfigV1',null));
  await denied(request(configPath('backupPolicy'),null));
  await denied(request('meirSubStudioCloudAccessV1',signedManager));
  await denied(request('meirSubStudioAdminsV1',signedManager));
  await denied(request(adminMarker(owner.uid),signedManager));
  await denied(request(accessPath(owner.uid),other));
  await denied(commit(owner,{update:{name:`${docs}/${adminMarker(owner.uid)}`,fields:{enabled:{booleanValue:true}}}}));
  await denied(commit(signedManager,{update:{name:`${docs}/${adminMarker(owner.uid)}`,fields:{enabled:{booleanValue:true}}}}));
  await denied(commit(signedManager,{update:{name:`${docs}/${configPath('sharedDefaults')}`,fields:{
    assPreset:{stringValue:'source'},batchSize:{integerValue:'20'},autoFollow:{booleanValue:true},
    html:{stringValue:'not allowed'}}},updateTransforms:[{fieldPath:'updatedAt',setToServerValue:'REQUEST_TIME'}]}));
  await management.setPolicy(null,false);
  assert.equal((await management.policy()).value,false);

  assert.equal(await store(signedManager).head(),null);
  await store(signedManager).put(null,small); // Has the ordinary owner's access, no more.
  assert.equal(await store(signedManager).get(await store(signedManager).head()),smallText);

  for (const account of [null,other,signedManager]) {
    await denied(request(at(owner.uid),account));
    await denied(request(atSlot(owner.uid,0),account));
    await denied(request('meirSubStudioBackupV1',account));
    await denied(request(at(owner.uid),account,'DELETE'));
    await denied(commit(account,headWrite(owner.uid,small.digest,1)));
    await denied(commit(account,chunkWrite(owner.uid,0,small.digest,small.chunks[0])));
    await denied(request(atSlot(owner.uid,0),account,'DELETE'));
  }
  await denied(commit(owner,headWrite(owner.uid,small.digest,1,{admin:{booleanValue:true}})));
  await denied(commit(other,{update:{name:`${docs}/substudioRoles/${other.uid}`,fields:{admin:{booleanValue:true}}}}));
  await denied(request('unrelated/example',signedManager));

  // Owner writes must use the app's complete, consistent post-commit snapshot.
  await denied(commit(owner,headWrite(owner.uid,small.digest,2)));
  await denied(commit(owner,headWrite(owner.uid,'a'.repeat(64),1)));
  await denied(commit(owner,chunkWrite(owner.uid,0,small.digest,small.chunks[0])));
  await denied(commit(owner,headWrite(owner.uid,small.digest,1),chunkWrite(owner.uid,1,small.digest,small.chunks[0])));
  await denied(commit(owner,headWrite(owner.uid,small.digest,1),chunkWrite(owner.uid,0,small.digest,Buffer.alloc(640001))));
  await denied(commit(owner,headWrite(owner.uid,small.digest,1),{delete:`${docs}/${atSlot(owner.uid,0)}`}));
  await denied(request(atSlot(owner.uid,0),owner,'DELETE'));
  assert.equal((await ownerStore.head()).updateTime,previous.updateTime);

  const largeText = randomBytes(4000000).toString('base64');
  const large = await packFirebase(largeText);
  assert.equal(large.chunks.length,7);
  const largeResult = await ownerStore.put(previous,large);
  assert.equal(await ownerStore.get(largeResult),largeText);
  await denied(commit(owner,headWrite(owner.uid,large.digest,7),chunkWrite(owner.uid,6,large.digest,Buffer.alloc(354305))));
  const final = await ownerStore.put(largeResult,small);
  assert.equal(await ownerStore.get(final),smallText);
  for (let slot=1; slot<7; slot++) assert.equal((await request(atSlot(owner.uid,slot),owner)).status,404);
  // Switch to approval-only with an existing backup, authorize it, suspend it, and restore access.
  await management.setPolicy(await management.policy(),true);
  await noPermission(ownerStore.head());
  await denied(request(atSlot(owner.uid,0),owner));
  assert.equal(await management.access(owner.uid),null);
  await management.setAccess(owner.uid,null,'approved');
  assert.equal((await managerStore(owner).access()).value,'approved');
  await noPermission(managerStore(owner).setAccess(owner.uid,await managerStore(owner).access(),'suspended'));
  assert.equal(await ownerStore.get(await ownerStore.head()),smallText);
  const approvedLarge = await ownerStore.put(final,large);
  assert.equal(await ownerStore.get(approvedLarge),largeText);
  await management.setAccess(owner.uid,await management.access(owner.uid),'suspended');
  await noPermission(ownerStore.head());
  await noPermission(ownerStore.get(approvedLarge));
  await noPermission(ownerStore.put(approvedLarge,small));
  await management.setPolicy(await management.policy(),false);
  await noPermission(ownerStore.head());
  await management.setAccess(owner.uid,await management.access(owner.uid),'approved');
  assert.equal(await ownerStore.get(await ownerStore.head()),largeText);
  await adminDb.doc(adminMarker(manager.uid)).delete();
  assert.equal(await management.admin(),false);
  await noPermission(management.setPolicy(await management.policy(),true));
  await noPermission(management.access(owner.uid));
  console.log('PASS: verified admin marker, no client role writes, public template, private backups, approval and suspension, live role revocation');
  console.log('PASS: 1.8.30 legacy restore, 7-chunk and shrink roundtrip, complete manifest and slot guards, owner isolation and no admin/role escalation');
} finally {
  await adminDb.terminate();
  await deleteApp(app);
}
