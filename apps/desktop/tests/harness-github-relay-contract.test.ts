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
})
