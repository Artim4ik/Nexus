import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Input, Select, Field, Spinner } from './ui'
import type { ChatHarnessJob } from '../../electron/chatgpt-free/protocol.js'

type Project = {id:string;name:string;rootPath:string}
const msg = (e:unknown) => e instanceof Error ? e.message : String(e)

export function ChatGptFreeHarnessPanel({projects}:{projects:Project[]}) {
  const [jobs,setJobs] = useState<ChatHarnessJob[]>([])
  const [selectedId,setSelectedId] = useState('')
  const [title,setTitle] = useState('')
  const [goal,setGoal] = useState('')
  const [projectId,setProjectId] = useState('')
  const [workerCount,setWorkerCount] = useState(3)
  const [createFolder,setCreateFolder] = useState(true)
  const [autoOpenDrafts,setAutoOpenDrafts] = useState(false)
  const [links,setLinks] = useState<Record<string,string>>({})
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [note,setNote] = useState('')
  const [relayId,setRelayId] = useState('')
  const [relayStatus,setRelayStatus] = useState('')
  const [relayPath,setRelayPath] = useState('')
  const [relayRoot,setRelayRoot] = useState('project')
  const [relayAction,setRelayAction] = useState<'workspace.list'|'workspace.read'|'workspace.mkdir'>('workspace.list')
  const job=jobs.find(j=>j.id===selectedId)

  const reload=async()=>{
    const updated=await window.nexus.chatgpt.harness.list()
    setJobs(updated)
    if(!selectedId && updated.length)setSelectedId(updated[0]!.id)
  }
  useEffect(()=>{void reload().catch(e=>setError(msg(e)))},[])
  useEffect(()=>{
    void window.nexus.settings.get('harness.chatgpt.autoOpenDrafts')
      .then(value=>setAutoOpenDrafts(value==='true'))
      .catch(e=>setNote('Auto-open preference: '+msg(e)))
  },[])
  useEffect(()=>{
    if(!selectedId || job?.status==='complete')return
    // Poll only while this panel is mounted. A missing or blocked report never
    // becomes success; the coordinator stays WAITING, even after app restart.
    let active=true
    let working=false
    const tick=async()=>{
      if(working)return
      working=true
      try{
        const updated=await window.nexus.chatgpt.harness.refresh(selectedId)
        if(active)setJobs(old=>old.map(j=>j.id===updated.id?updated:j))
      }catch(e){if(active)setNote('Report sync: '+msg(e))}
      finally{working=false}
    }
    const interval=setInterval(()=>void tick(),60000)
    return ()=>{active=false;clearInterval(interval)}
  },[selectedId,job?.status])

  const action=async(run:()=>Promise<void>)=>{
    setBusy(true);setError('')
    try{await run()}catch(e){setError(msg(e))}
    finally{setBusy(false)}
  }
  const replace=(j:ChatHarnessJob)=>{
    setJobs(old=>old.some(x=>x.id===j.id)?old.map(x=>x.id===j.id?j:x):[j,...old])
    setSelectedId(j.id)
  }
  // A ChatGPT Free conversation cannot be auto-sent via the consumer API.
  // This explicit action creates a SEPARATE executable CLI task DAG from the saved goal.
  // The persisted marker prevents accidental duplicate dispatch after reopening NEXUS.
  const runWithCli=(source:ChatHarnessJob)=>void action(async()=>{
    const key=`harness.cliFromChat.${source.id}`
    const prior=await window.nexus.settings.get(key)
    if(prior){setNote('CLI workflow was already created for this goal. Open Claude Code / Codex mode to review tasks: '+prior);return}
    const discovered=await window.nexus.agents.discover()
    if(!discovered.some(a=>a.installed&&a.authenticated!==false))
      throw Error('No installed and authenticated Claude Code/Codex CLI is available. Sign in to a supported CLI first, then retry.')
    const planned=await window.nexus.tasks.plan({request:`${source.title}\n\n${source.goal}`,projectRoot:source.projectRoot})
    if(!planned.tasks.length)throw Error('CLI planner created no executable tasks')
    const ids=planned.tasks.map(t=>t.id)
    await window.nexus.settings.set(key,ids.join(','))
    await window.nexus.tasks.tick()
    const actual=await window.nexus.tasks.list()
    const batch=actual.filter(t=>ids.includes(t.id))
    setNote(`Separate CLI workflow saved (${ids.length} tasks; ${batch.filter(t=>t.status==='running').length} running, ${batch.filter(t=>t.status==='failed').length} failed). Use Claude Code / Codex mode to monitor statuses, approvals and evidence. ChatGPT browser chats remain manual.`)
  })
  const create=()=>void action(async()=>{
    const j=await window.nexus.chatgpt.harness.create({title,goal,projectId,workerCount,createFolder})
    replace(j)
    if(autoOpenDrafts){
      try{
        const r=await window.nexus.chatgpt.harness.openDraftBatch(j.id,'coordinator')
        setNote(`Job saved; PowerShell requested ${r.opened} coordinator tab. Send the draft yourself. Actual ChatGPT conversation is not yet linked.`)
      }catch(e){setNote('Job saved; coordinator auto-open failed: '+msg(e))}
    }else setNote('Job saved. ChatGPT chats require a real user turn; link each conversation below.')
  })
  const copyRole=(id:string)=>void action(async()=>{
    if(!job)return
    if(id!=='orchestrator'&&!job.approvedPlan)throw Error('First run the coordinator chat, refresh its GitHub plan and review/approve assignments')
    const prompt=await window.nexus.chatgpt.harness.prompt(job.id,id)
    await navigator.clipboard.writeText(prompt)
    await window.nexus.chatgpt.openNew()
    setNote('Role prompt copied; paste and send it in the ChatGPT chat, then attach its /c/... URL. Opening a tab is not a running worker.')
  })
  const openBatch=(batch:'coordinator'|'workers'|'all')=>void action(async()=>{
    if(!job)return
    const res=await window.nexus.chatgpt.harness.openDraftBatch(job.id,batch)
    setNote(`PowerShell requested ${res.opened} ChatGPT tabs. Drafts may be prefilled but no message submission, conversation ID, or worker execution was verified. Review drafts, press Send yourself, then attach each real conversation URL.`)
  })
  const bind=(id:string)=>void action(async()=>{
    if(!job)return
    replace(await window.nexus.chatgpt.harness.bind(job.id,id,links[id]||''))
    setNote('Existing ChatGPT conversation linked. It is not automatically contacted; give it the role prompt.')
  })
  const refresh=()=>void action(async()=>{
    if(job)replace(await window.nexus.chatgpt.harness.refresh(job.id))
    setNote('Checked private GitHub report files. Reports still require evidence review.')
  })
  const sendRelay=()=>void action(async()=>{
    const r=await window.nexus.chatgpt.relay.send({type:relayAction,root:relayRoot,path:relayPath,purpose:'User requested scoped NEXUS Relay action'})
    setRelayId(r.id);setRelayStatus('Queued; not executed until a real relay result exists')
  })
  const inspectRelay=()=>void action(async()=>{
    const r=await window.nexus.chatgpt.relay.receipt(relayId)
    setRelayStatus(r? `${r.status} (exit ${r.exit_code ?? '?'}) ${(r.stdout||r.stderr||r.error||'').slice(0,450)}`
      :'Pending: no confirmed Windows result in GitHub yet')
  })

  return <Panel title="ChatGPT Free — GitHub Relay Orchestrator">
    <div className="flex flex-col gap-3 text-[12px]">
      <p className="text-dim">
        Native NEXUS job registry with durable fan-out/fan-in and GitHub Terminal Relay.
        ChatGPT Free browser chats are user-activated, not autonomous background processes.
        The orchestrator remains WAITING until independent worker evidence and final review.
      </p>
      <Field label="Provider">
        <Select value="chatgpt-free" disabled><option value="chatgpt-free">ChatGPT Free (manual conversations + GitHub plugin)</option></Select>
      </Field>
      <Field label="Task name"><Input value={title} onChange={e=>setTitle(e.target.value)} placeholder="e.g. Fix Roblox game and validate" /></Field>
      <Field label="Goal"><textarea rows={4} value={goal} onChange={e=>setGoal(e.target.value)} placeholder="Describe the completed deliverable and objective acceptance checks" /></Field>
      <Field label="Existing NEXUS project">
        <Select value={projectId} onChange={e=>setProjectId(e.target.value)}>
          <option value="">— select project —</option>
          {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      </Field>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={createFolder} onChange={e=>setCreateFolder(e.target.checked)} />
        Create separate NEXUS-ChatGPT-Tasks/job-ID subfolder (or reuse project root)
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={autoOpenDrafts} onChange={event=>{
          const enabled=event.target.checked
          setAutoOpenDrafts(enabled)
          void window.nexus.settings.set('harness.chatgpt.autoOpenDrafts',String(enabled))
            .catch(e=>setError('Auto-open preference: '+msg(e)))
        }} />
        Automatically open coordinator draft when the job is created and all approved worker tabs after plan approval (PowerShell only; no message sending)
      </label>
      <Field label="Number of ChatGPT Free worker chats (1–20)">
        <Input type="number" min={1} max={20} value={workerCount}
          onChange={e=>setWorkerCount(Math.max(1,Math.min(20,Number(e.target.value)||1)))} />
      </Field>
      <Button variant="primary" disabled={busy||!projectId||!title.trim()||!goal.trim()} onClick={create}>
        {busy?<Spinner/>:'Create coordinated ChatGPT Free job'}
      </Button>
      {jobs.length>0&&<Field label="Saved jobs">
        <Select value={selectedId} onChange={e=>setSelectedId(e.target.value)}>
          {jobs.map(j=><option key={j.id} value={j.id}>{j.title} · {j.status}</option>)}
        </Select>
      </Field>}
      {job&&<>
        <div className="rounded-lg bg-panel2 p-3 flex flex-col gap-1">
          <div>Job: <code>{job.id}</code> <Badge tone={job.status==='complete'?'ok':'accent'}>{job.status}</Badge></div>
          <div>Workspace: <code className="break-all">{job.workspacePath}</code></div>
          <div>Confirmed workers: {job.workers.filter(w=>w.role==='worker'&&w.state==='verified').length} / {job.workers.length-1}</div>
        </div>
        <div className="rounded-lg border border-line p-3 flex flex-col gap-2">
          <strong>Want actual automatic workers instead of manual ChatGPT chats?</strong>
          <p className="text-dim">Create a separate executable task plan from this saved goal. Only installed, signed-in Claude Code/Codex CLI workers can execute; normal ChatGPT Free chats are not started or messaged automatically.</p>
          <Button disabled={busy} onClick={()=>runWithCli(job)}>Plan & run this goal with CLI agents</Button>
        </div>
        <div className="rounded-lg border border-line p-3 flex flex-col gap-2">
          <strong>Open ChatGPT tabs through local Windows PowerShell</strong>
          <p className="text-dim">NEXUS opens existing linked chats or prefilled role drafts. The prompt may appear in browser history. Do not include credentials. Opening tabs does not send prompts or start autonomous ChatGPT Free agents.</p>
          <Button disabled={busy} onClick={()=>openBatch('coordinator')}>Open coordinator draft in PowerShell</Button>
          <Button disabled={busy||!job.approvedPlan} onClick={()=>openBatch('all')}>Open coordinator + all approved workers in PowerShell</Button>
        </div>
        <Button disabled={busy} onClick={refresh}>Refresh actual GitHub worker reports</Button>
        {!job.approvedPlan&&<p className="text-dim">
          First open the coordinator chat and send its prompt. The coordinator writes
          nexus-harness/plans/{job.id}.json on private GitHub. Refresh, review and approve
          the task split below before starting worker chats.
        </p>}
        {job.pendingPlan&&<div className="border border-line rounded-lg p-3 flex flex-col gap-2">
          <strong>Coordinator plan — review before granting scopes</strong>
          {job.pendingPlan.assignments.map(a=><div key={a.worker_id} className="bg-panel2 p-2 rounded-md">
            <strong>{a.worker_id}: {a.title}</strong>
            <p className="whitespace-pre-wrap">{a.instructions}</p>
            <p>Acceptance: {a.acceptance.join('; ')}</p>
          </div>)}
          <Button disabled={busy} onClick={()=>void action(async()=>{
            replace(await window.nexus.chatgpt.harness.approvePlan(job.id))
            if(autoOpenDrafts){
              try{
                const r=await window.nexus.chatgpt.harness.openDraftBatch(job.id,'all')
                setNote(`Worker plan approved; PowerShell requested ${r.opened} ChatGPT tabs. No prompt submission was verified; review and send each draft.`)
              }catch(e){setNote('Plan approved; tab auto-open failed: '+msg(e))}
            }else setNote('Worker assignments accepted. Now send scoped prompts into worker chats manually.')
          })}>Approve coordinator plan and worker scopes</Button>
        </div>}
        {job.approvedPlan&&!job.pendingPlan&&<Badge tone="ok">Coordinator plan reviewed and approved</Badge>}
        {job.workers.map(w=><div key={w.id} className="border border-line rounded-lg p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between"><strong>{w.id}</strong><Badge tone={w.state==='verified'?'ok':w.state==='blocked'?'bad':'dim'}>{w.state}</Badge></div>
          {w.assignment&&<div className="bg-panel2 rounded-md p-2">
            <strong>{w.assignment.title}</strong>
            <p className="whitespace-pre-wrap">{w.assignment.instructions}</p>
          </div>}
          <Button disabled={busy||(w.role==='worker'&&!job.approvedPlan)} onClick={()=>copyRole(w.id)}>
            Copy role prompt + open new chat
          </Button>
          <Button disabled={busy||(w.role==='worker'&&!job.approvedPlan)}
            onClick={()=>void action(async()=>{
              await window.nexus.chatgpt.harness.openDesktopDraft(job.id,w.id)
              setNote('ChatGPT Desktop draft opened if codex:// is installed. Verify, press Send yourself, then bind its actual conversation URL.')
            })}>
            Open ChatGPT Desktop draft (prefill only)
          </Button>
          {w.chatUrl&&<Button onClick={()=>void action(()=>window.nexus.chatgpt.harness.openChat(w.chatUrl!))}>Open linked existing chat</Button>}
          <Field label="Use existing chat URL or attach newly opened conversation">
            <Input value={links[w.id]??w.chatUrl??''} onChange={e=>setLinks(old=>({...old,[w.id]:e.target.value}))}
              placeholder="https://chatgpt.com/c/..." />
          </Field>
          <Button disabled={busy||!(links[w.id]||w.chatUrl)} onClick={()=>bind(w.id)}>Bind conversation</Button>
          {w.report&&<div className="bg-panel2 p-2 rounded-md">
            <div>Report: <strong>{w.report.status}</strong></div>
            <div className="whitespace-pre-wrap">{w.report.summary}</div>
            <div>Evidence: {w.report.evidence.join(' | ')||'none'}</div>
            {w.report.pr_url&&<a className="text-accent" href={w.report.pr_url} target="_blank" rel="noopener noreferrer">Review GitHub PR</a>}
            {w.role==='worker'&&w.state==='reported'&&
              <Button disabled={busy} onClick={()=>void action(async()=>{
                replace(await window.nexus.chatgpt.harness.verify(job.id,w.id))
              })}>I reviewed the evidence — verify worker</Button>}
          </div>}
        </div>)}
        {job.status==='ready_for_final_review'&&<p>
          Workers verified. Ask the linked orchestrator for final integration and QA report, then refresh.
        </p>}
        <Button variant="primary" disabled={busy||job.status!=='ready_for_final_review'||job.workers[0]?.state!=='reported'}
          onClick={()=>void action(async()=>replace(await window.nexus.chatgpt.harness.finish(job.id)))}>
          Accept final evidence and complete job
        </Button>
      </>}
      <div className="border-t border-line pt-3 flex flex-col gap-2">
        <strong>PowerShell GitHub Relay (scoped AUTO DEV)</strong>
        <p className="text-dim">The real Windows relay must be running and gh authenticated. This queues structured actions only, never arbitrary PowerShell or deletion commands.</p>
        <Select value={relayAction} onChange={e=>setRelayAction(e.target.value as typeof relayAction)}>
          <option value="workspace.list">List</option><option value="workspace.read">Read</option><option value="workspace.mkdir">Create folder</option>
        </Select>
        <Select value={relayRoot} onChange={e=>setRelayRoot(e.target.value)}>
          {['project','desktop','documents','downloads','pictures','videos'].map(r=><option key={r} value={r}>{r}</option>)}
        </Select>
        <Input value={relayPath} onChange={e=>setRelayPath(e.target.value)} placeholder="Relative path within selected Relay root"/>
        <Button disabled={busy||!relayPath.trim()} onClick={sendRelay}>Queue structured Windows action</Button>
        {relayId&&<><code>{relayId}</code><Button disabled={busy} onClick={inspectRelay}>Check actual Relay receipt</Button></>}
        {relayStatus&&<p role="status" className="whitespace-pre-wrap break-all">{relayStatus}</p>}
      </div>
      {error&&<p role="alert" className="text-bad">{error}</p>}
      {note&&<p role="status" className="text-dim">{note}</p>}
    </div>
  </Panel>
}
