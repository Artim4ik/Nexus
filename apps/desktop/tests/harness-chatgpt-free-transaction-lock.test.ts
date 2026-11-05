import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'

function fixture(run:(root:string,file:string)=>void):void {
  const root=mkdtempSync(join(tmpdir(),'nexus-chatfree-lock-'))
  const file=join(root,'jobs.json')
  try {run(root,file)} finally {rmSync(root,{recursive:true,force:true})}
}
const input=(root:string,title:string)=>({title,goal:'preserve state',projectRoot:root,createFolder:false,workerCount:1})

describe('ChatGPT Free cross-instance state transactions',()=>{
  it('preserves jobs created by two independently instantiated coordinators',()=>fixture((root,file)=>{
    const a=new ChatGptFreeHarness(file)
    const b=new ChatGptFreeHarness(file)
    const first=a.create(input(root,'A'))
    const second=b.create(input(root,'B'))
    expect(new ChatGptFreeHarness(file).list().map(j=>j.id).sort()).toEqual([first.id,second.id].sort())
    expect(existsSync(file+'.lock')).toBe(false)
  }))
  it('does not erase an earlier binding when another instance binds a different role',()=>fixture((root,file)=>{
    const a=new ChatGptFreeHarness(file)
    const b=new ChatGptFreeHarness(file)
    const job=a.create(input(root,'Bindings'))
    a.bind(job.id,'worker-01','https://chatgpt.com/c/12345678')
    b.bind(job.id,'orchestrator','https://chatgpt.com/c/87654321')
    const workers=JSON.parse(readFileSync(file,'utf8'))[0].workers
    expect(workers.find((w:{id:string})=>w.id==='worker-01').chatUrl).toBe('https://chatgpt.com/c/12345678')
    expect(workers.find((w:{id:string})=>w.id==='orchestrator').chatUrl).toBe('https://chatgpt.com/c/87654321')
  }))
  it('refuses a live or orphaned lock without overwriting state or stealing it',()=>fixture((root,file)=>{
    const store=new ChatGptFreeHarness(file)
    const job=store.create(input(root,'Initial'))
    mkdirSync(file+'.lock')
    const before=readFileSync(file,'utf8')
    expect(()=>store.create(input(root,'Blocked'))).toThrow(/locked/)
    expect(readFileSync(file,'utf8')).toBe(before)
    expect(existsSync(file+'.lock')).toBe(true)
    rmSync(file+'.lock',{recursive:true})
    expect(store.get(job.id).id).toBe(job.id)
    store.create(input(root,'Recovered'))
    expect(store.list()).toHaveLength(2)
    expect(existsSync(file+'.lock')).toBe(false)
  }))
  it('releases the lock on validation errors and leaves durable contents unchanged',()=>fixture((root,file)=>{
    const store=new ChatGptFreeHarness(file)
    const job=store.create(input(root,'Validation'))
    const before=readFileSync(file,'utf8')
    expect(()=>store.bind(job.id,'worker-01','not-a-chat-url')).toThrow()
    expect(()=>store.approvePlan(job.id)).toThrow()
    expect(readFileSync(file,'utf8')).toBe(before)
    expect(existsSync(file+'.lock')).toBe(false)
  }))
})
