import { describe, expect, it } from 'vitest'
import { buildRelayRequest } from '../electron/chatgpt-free/relay-client'

const id='nexus-12345678'
describe('Artem GitHub Terminal Relay native request contract',()=>{
 it('emits exact version 1 structured job accepted by the Windows relay',()=>{
   expect(buildRelayRequest({type:'workspace.mkdir',root:'documents',
     path:'NEXUS-Tasks/task-001',purpose:'Set up isolated user project'},id))
     .toEqual({version:1,id,type:'workspace.mkdir',root:'documents',
       path:'NEXUS-Tasks/task-001',purpose:'Set up isolated user project'})
 })
 it('rejects arbitrary shell commands, unauthorized roots and traversal',()=>{
   const good={type:'workspace.read' as const,root:'project',path:'scenes/test.py',purpose:'Inspect'}
   expect(()=>buildRelayRequest({...good,type:'terminal.run' as never},id)).toThrow()
   expect(()=>buildRelayRequest({...good,root:'C:/Windows'},id)).toThrow()
   expect(()=>buildRelayRequest({...good,path:'../../.ssh/key'},id)).toThrow()
   expect(()=>buildRelayRequest({...good,path:'.git/config'},id)).toThrow()
   expect(()=>buildRelayRequest({...good,path:'C:\\Windows\\System32'},id)).toThrow()
   expect(()=>buildRelayRequest({...good,path:'AppData/Roaming/test'},id)).toThrow()
 })
 it('validates write/patch byte limit, literal match and test runners',()=>{
   const base={root:'project',path:'scenes/test.py',purpose:'Update'}
   expect(()=>buildRelayRequest({...base,type:'workspace.write',content:'x'.repeat(6001)},id)).toThrow()
   expect(()=>buildRelayRequest({...base,type:'workspace.patch',content:'new'},id)).toThrow()
   expect(()=>buildRelayRequest({...base,type:'workspace.test',runner:'powershell'},id)).toThrow()
   expect(buildRelayRequest({...base,type:'workspace.test',runner:'python-syntax'},id).runner).toBe('python-syntax')
 })
 it('rejects non-string and oversized patch match fields from untrusted IPC',()=>{
   const base={type:'workspace.patch' as const,root:'project',path:'src/test.txt',
     purpose:'Replace exact content',content:'new'}
   for(const find of [{},[],42,true]) {
     expect(()=>buildRelayRequest({...base,find} as unknown as Parameters<typeof buildRelayRequest>[0],id)).toThrow('Invalid scoped Relay action')
   }
   expect(()=>buildRelayRequest({...base,find:'🔒'.repeat(2000)},id)).toThrow('Invalid scoped Relay action')
   expect(buildRelayRequest({...base,find:'old'},id).find).toBe('old')
 })
 it('keeps trusted relay id/version even when an IPC payload contains spoofed metadata',()=>{
   const payload={
     type:'workspace.read' as const,root:'project',path:'scenes/test.py',purpose:'Inspect',
     id:'attacker-controlled',version:999,approval_mode:'auto_safe',extra:'unauthorized',
   }
   const request=buildRelayRequest(payload,id)
   expect(request).toEqual({
     version:1,id,type:'workspace.read',root:'project',path:'scenes/test.py',purpose:'Inspect',
   })
   expect(JSON.parse(JSON.stringify(request))).not.toHaveProperty('approval_mode')
 })
 it('serializes only fields belonging to each permitted operation',()=>{
   const base={root:'project',path:'scenes/test.py',purpose:'Verify'}
   expect(buildRelayRequest({...base,type:'workspace.test',runner:'node-syntax',
     content:'malicious-extra',find:'ignored'},id)).toEqual({
     version:1,id,...base,type:'workspace.test',runner:'node-syntax',
   })
   expect(buildRelayRequest({...base,type:'workspace.patch',content:'replacement',find:'original',
     runner:'node-syntax'},id)).toEqual({
     version:1,id,...base,type:'workspace.patch',content:'replacement',find:'original',
   })
   expect(()=>buildRelayRequest({...base,type:'workspace.read',path:null} as unknown as Parameters<typeof buildRelayRequest>[0],id))
     .toThrow('Invalid scoped Relay action')
 })

})
