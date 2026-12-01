import { showToast } from '../lib/toast'
/** Display the staff directory and coordinate filters, account details, and account actions. */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { UserRoundPlus, Search, MoreHorizontal, Eye, ShieldCheck, ShieldAlert, UserX, LoaderCircle, Mail, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from '@/components/ui/table'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { fetchList, fetchDetail, fetchCreate, createStaff, submitAction, type StaffList, type StaffRow, type Details, type Action, type Enrollment } from './api'
import { EnrollmentDialog } from './EnrollmentDialog'
export const initials=(name:string)=>name.trim().split(/\s+/).slice(0,2).map(part=>part[0]).join('').toUpperCase()
// Presentation labels only; filtering and account actions retain the server's status values.
const statusLabel=(value:string,label:string)=>value==='deactivated'?'Inactive':label.replace(/(^|\s)[a-z]/g,letter=>letter.toUpperCase())
export function Status({value,label}:{value:string;label:string}){return <Badge variant="outline" className="staff-status" data-account-status={value}>{statusLabel(value,label)}</Badge>}
function AccountMenu({row,view,act}:{row:StaffRow;view:()=>void;act:(action:Action)=>void}) {
 const [details,setDetails]=useState<Details|null>(null),[error,setError]=useState('')
 const load=()=>{setDetails(null);setError('');fetchDetail(row.detail).then(setDetails).catch(reason=>setError(String(reason.message)))}
 const isDestructive=(action:Action)=>['Reject Account','Deactivate Account'].includes(action.label)
 const renderAction=(action:Action,destructive=false)=><DropdownMenuItem key={action.url} variant={destructive?'destructive':'default'} className={destructive?'staff-menu-item-destructive':'staff-menu-item'} onSelect={()=>setTimeout(()=>act(action),0)}>{destructive?<ShieldAlert aria-hidden="true" size={16}/>:<ShieldCheck aria-hidden="true" size={16}/>}{action.label}</DropdownMenuItem>
 const regularActions=details?.actions.filter(action=>!isDestructive(action))||[],destructiveActions=details?.actions.filter(isDestructive)||[]
 return <DropdownMenu onOpenChange={open=>{if(open)load()}}><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${row.name}`}><MoreHorizontal size={16}/></Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="staff-menu"><DropdownMenuItem className="staff-menu-item" onSelect={()=>setTimeout(view,0)}><Eye aria-hidden="true" size={16}/>View Details</DropdownMenuItem>{error ? <DropdownMenuItem className="staff-menu-item" onSelect={event=>{event.preventDefault();load()}}>Retry loading actions</DropdownMenuItem> : !details ? <DropdownMenuItem className="staff-menu-item" disabled><LoaderCircle className="size-4 animate-spin"/>Loading actions</DropdownMenuItem> : <>{regularActions.map(action=>renderAction(action))}{destructiveActions.length>0&&<><DropdownMenuSeparator/>{destructiveActions.map(action=>renderAction(action,true))}</>}</>}</DropdownMenuContent></DropdownMenu>}
// MODAL: Manage staff filters, rows, and dialogs
export function Staff({ initial }: { initial: StaffList }) {
  // The directory state tracks the current server results and requested filters.
  const [data, setData] = useState(initial)
  const [search, setSearch] = useState(initial.term)
  const [request, setRequest] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // The selected staff member and loaded account details share the side panel.
  const [drawer, setDrawer] = useState<StaffRow | null>(null)
  const [details, setDetails] = useState<Details | null>(null)
  const [detailError, setDetailError] = useState('')
  const [detailVersion, setDetailVersion] = useState(0)

  // Keep the enrollment form values and its server-issued token together.
  const [add, setAdd] = useState(false)
  const [csrf, setCsrf] = useState('')
  const [formError, setFormError] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')

  // Track the selected account action, its required reason, and the returned enrollment link.
  const [operation, setOperation] = useState<{ row: StaffRow; action: Action } | null>(null)
  const [reason, setReason] = useState('')
  const [actionError, setActionError] = useState('')
  const [link, setLink] = useState<Enrollment | null>(null)
  const [busy, setBusy] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const submissionLock = useRef(false)
  const trigger = useRef<HTMLElement | null>(null)

  // Translate the visible filters into the query parameters expected by the staff directory.
  function buildListUrl(status = data.status, query = search, sort = data.sort, page = 1) {
    const listUrl = new URL(data.index, location.origin)
    if (status) listUrl.searchParams.set('status', status)
    if (query.trim()) listUrl.searchParams.set('q', query.trim().slice(0, 100))
    if (sort !== 'newest') listUrl.searchParams.set('sort', sort)
    if (page > 1) listUrl.searchParams.set('page', String(page))
    return listUrl.href
  }

  // Start a list refresh and reflect the chosen filters in the address bar.
  // STAFF: Load staff matching the requested filters
  function navigate(status = data.status, query = search, sort = data.sort, page = 1) {
    if (timer.current) clearTimeout(timer.current)
    query = query.trim().slice(0, 100)
    setSearch(query)

    const listUrl = buildListUrl(status, query, sort, page)
    setLoading(true)
    setRequest(listUrl)
    setRefreshVersion(version => version + 1)
    history.replaceState(null, '', listUrl)
  }

  // Refresh the list when its request changes and cancel the request when the effect is replaced.
  useEffect(() => {
    if (!request) return

    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000)

    fetchList(request, controller.signal)
      .then(staffList => {
        setData(staffList)
        setError('')
        setLoading(false)
      })
      .catch(failure => {
        if (!controller.signal.aborted) {
          setError(failure.message)
          setLoading(false)
        } else if (!disposed) {
          setError('Loading timed out. Please retry.')
          setLoading(false)
        }
      })

    let disposed = false
    return () => {
      disposed = true
      controller.abort()
      clearTimeout(timeout)
    }
  }, [request, refreshVersion])

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  // Load details for the selected account and release the request when the selection changes.
  useEffect(() => {
    if (!drawer) return

    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000)
    let disposed = false

    fetchDetail(drawer.detail, controller.signal)
      .then(setDetails)
      .catch(failure => {
        if (!disposed) {
          setDetailError(controller.signal.aborted ? 'Loading timed out. Please retry.' : failure.message)
        }
      })
      .finally(() => clearTimeout(timeout))

    return () => {
      disposed = true
      clearTimeout(timeout)
      controller.abort()
    }
  }, [drawer, detailVersion])

  function show(row: StaffRow) {
    trigger.current = document.activeElement as HTMLElement
    setDetails(null)
    setDetailError('')
    setDrawer(row)
  }

  function choose(row: StaffRow, action: Action) {
    trigger.current = document.activeElement as HTMLElement
    setReason('')
    setActionError('')
    setOperation({ row, action })
  }

  // Clear the previous form values before opening a new enrollment form.
  function openAdd() {
    trigger.current = document.activeElement as HTMLElement
    setName('')
    setEmail('')
    setCsrf('')
    setFormError('')
    setAdd(true)
    loadForm()
  }

  function loadForm() {
    setFormError('')
    fetchCreate(data.create)
      .then(setCsrf)
      .catch(failure => setFormError(failure.message))
  }

  // Refresh the directory after a successful save and report refresh failures separately.
  async function refreshStaffList() {
    try {
      const staffList = await fetchList(buildListUrl(data.status, search, data.sort, data.page))
      setData(staffList)
      setError('')
    } catch {
      setError('The operation was saved, but the staff list could not be refreshed. Please retry.')
    }
  }

  // Create the account from the form and display the returned enrollment link.
  // STAFF: Create an account and show its enrollment link
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submissionLock.current || !event.currentTarget.reportValidity()) return

    submissionLock.current = true
    setBusy(true)
    setFormError('')

    const body = new FormData(event.currentTarget)
    try {
      const enrollment = await createStaff(data.create, body)
      setLink(enrollment)
      setAdd(false)
      await refreshStaffList()
    } catch (failure) {
      setFormError(failure instanceof Error ? failure.message : 'Creation was not confirmed.')
    } finally {
      submissionLock.current = false
      setBusy(false)
    }
  }

  // Validate the reason when required, then submit the selected account action.
  // FORM: Submit the selected staff action
  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!operation || submissionLock.current) return

    if (operation.action.reason && reason.trim().length < operation.action.min) {
      setActionError(`Enter a reason (${operation.action.min} to ${operation.action.max} characters).`)
      document.getElementById('staff-reason')?.focus()
      return
    }
    if (!event.currentTarget.reportValidity()) return

    submissionLock.current = true
    setBusy(true)
    setActionError('')

    try {
      const result = await submitAction(operation.action, reason)
      if ('link' in result) {
        setLink(result.link)
      } else {
        setDetails(result.details)
        showToast('success', 'Account updated.')
      }
      setOperation(null)
      setDetailVersion(version => version + 1)
      await refreshStaffList()
    } catch (failure) {
      setActionError(failure instanceof Error ? failure.message : 'Action was not confirmed.')
    } finally {
      submissionLock.current = false
      setBusy(false)
    }
  }

  const restoreFocus = (event: Event) => {
    event.preventDefault()
    if (trigger.current?.isConnected) trigger.current.focus()
  }
  const account = details
  const activeSearch = data.term.trim()
  const activeStatus = data.filters.find(filter => filter.value === data.status)?.label
  const activeSort = data.sort === 'oldest' ? 'Oldest First' : data.sort === 'name' ? 'Name' : data.sort === 'email' ? 'Email' : ''
  function clearFilters() { setSearch(''); navigate('', '', 'newest') }
  useEffect(() => {
    const host = document.getElementById('staff-filter-banner-react')
    const filterRow = document.querySelector('.staff-filter-row')
    if (!host || !filterRow) return
    filterRow.after(host)
    host.replaceChildren()
    if (!activeSearch && !data.status && !activeSort) return

    const banner = document.createElement('aside')
    banner.className = 'active-filter-banner'
    banner.setAttribute('aria-label', 'Active filters')
    const content = document.createElement('div')
    content.className = 'active-filter-banner-content'
    const title = document.createElement('strong')
    title.className = 'active-filter-banner-title'
    title.textContent = 'Active Filters'
    const chips = document.createElement('div')
    chips.className = 'active-filter-banner-chips'
    content.append(title, chips)

    function addChip(label: string, remove: () => void, accessibleLabel: string) {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'active-filter-banner-chip'
      chip.setAttribute('aria-label', accessibleLabel)
      chip.append(document.createTextNode(label + ' '))
      const close = document.createElement('span')
      close.setAttribute('aria-hidden', 'true')
      close.textContent = '\u00d7'
      chip.append(close)
      chip.addEventListener('click', remove)
      chips.append(chip)
    }

    if (activeSearch) addChip('Search: ' + activeSearch, () => {
      setSearch('')
      navigate(data.status, '', data.sort)
    }, 'Remove search filter')
    if (data.status) addChip('Status: ' + statusLabel(data.status, activeStatus || data.status), () => {
      navigate('', search, data.sort)
    }, 'Remove account status filter')
    if (activeSort) addChip('Sort: ' + activeSort, () => {
      navigate(data.status, search, 'newest')
    }, 'Remove sort filter')

    const clear = document.createElement('button')
    clear.type = 'button'
    clear.className = 'active-filter-banner-clear'
    clear.textContent = 'Clear All Filters'
    clear.addEventListener('click', clearFilters)
    banner.append(content, clear)
    host.append(banner)
  }, [activeSearch, activeStatus, activeSort, clearFilters, data.status, data.sort, navigate, search])

 return <> {createPortal(<Button onClick={openAdd} disabled={busy}><UserRoundPlus size={16}/>Add Staff</Button>,document.getElementById('staff-action-react')!)} <section className="staff-panel" aria-label="Staff directory" aria-busy={loading}> <div className="staff-controls">  <Tabs value={data.status} onValueChange={value=>navigate(value)}><TabsList aria-label="Account status" className="staff-tabs">{data.filters.map(filter=><TabsTrigger key={filter.value} value={filter.value} aria-label={`${statusLabel(filter.value,filter.label)} ${filter.count}`}>{statusLabel(filter.value,filter.label)}<span className="staff-tab-count">{filter.count}</span></TabsTrigger>)}</TabsList></Tabs>  <div className="staff-filter-row">   <div className="staff-search"><Search aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500"/><Input type="search" aria-label="Search staff" placeholder="Search Name or Email" value={search} onChange={event=>{const value=event.target.value;setSearch(value);if(timer.current)clearTimeout(timer.current);timer.current=setTimeout(()=>navigate(data.status,value),300)}}/></div>   <label className="sr-only" htmlFor="staff-sort">Sort staff</label><select id="staff-sort" value={data.sort} onChange={event=>navigate(data.status,search,event.target.value)}><option value="newest">Newest First</option><option value="oldest">Oldest First</option><option value="name">Name</option><option value="email">Email</option></select>   {(search || data.status || data.sort!=='newest')&&<Button className="staff-clear" variant="ghost" onClick={()=>{setSearch('');navigate('','','newest')}}>Clear Filters</Button>}  </div> </div> {error&&<div className="staff-error" role="alert">{error}<Button variant="outline" onClick={()=>navigate(data.status,search,data.sort,data.page)}>Retry</Button></div>} <Table className="staff-table"><colgroup><col className="staff-col-person"/><col className="staff-col-role"/><col className="staff-col-status"/><col className="staff-col-identity"/><col className="staff-col-signin"/><col className="staff-col-action"/></colgroup><TableHeader><TableRow><TableHead>Staff Member</TableHead><TableHead>Role</TableHead><TableHead>Account Status</TableHead><TableHead>Identity Verification</TableHead><TableHead>Last Sign-in</TableHead><TableHead className="text-right">Action</TableHead></TableRow></TableHeader><TableBody>{loading ? Array.from({length:5},(_,i)=><TableRow key={i}><TableCell colSpan={6}><div className="h-8 animate-pulse rounded bg-slate-100"/><span className="sr-only">Loading staff</span></TableCell></TableRow>) : data.rows.map(row=><TableRow key={row.id} data-staff-row={row.id}><TableCell><div className="staff-person"><span className="staff-avatar">{initials(row.name)}</span><div><strong>{row.name}</strong><p>{row.email}</p></div></div></TableCell><TableCell><Badge variant="outline">Staff</Badge></TableCell><TableCell><Status value={row.status} label={row.label}/></TableCell><TableCell><span className="staff-identity" data-tone={row.identityTone}>{row.identity}</span></TableCell><TableCell><span className="text-xs">{row.lastLogin}</span><p className="staff-secondary">Created {row.created}</p></TableCell><TableCell className="text-right"><AccountMenu row={row} view={()=>show(row)} act={action=>choose(row,action)}/></TableCell></TableRow>)}{!loading&&!data.rows.length&&<TableRow><TableCell colSpan={6} className="py-10 text-center">{data.term||data.status?'No staff match your filters.':'No staff accounts yet.'}</TableCell></TableRow>}</TableBody></Table> <footer className="staff-pagination"><span>{data.total ? `Showing ${(data.page-1)*data.perPage+1}-${Math.min(data.page*data.perPage,data.total)} of ${data.total} staff`:'0 staff'}</span><div><Button variant="outline" disabled={loading||data.page<=1} onClick={()=>navigate(data.status,search,data.sort,data.page-1)}>Previous</Button><span>Page {data.page} of {Math.max(data.pages,1)}</span><Button variant="outline" disabled={loading||data.page>=data.pages} onClick={()=>navigate(data.status,search,data.sort,data.page+1)}>Next</Button></div></footer> </section> <Dialog open={add} onOpenChange={open=>{if(!busy)setAdd(open)}}><DialogContent className="staff-dialog" onCloseAutoFocus={restoreFocus} onEscapeKeyDown={event=>{if(busy)event.preventDefault()}} onPointerDownOutside={event=>{if(busy)event.preventDefault()}}><DialogHeader><DialogTitle>Add Staff Account</DialogTitle><DialogDescription>Enter the staff member's information to generate their enrollment link.</DialogDescription></DialogHeader><form onSubmit={save}><div className="staff-form-body">{formError&&<div role="alert" className="staff-error">{formError}{!csrf&&<Button type="button" variant="outline" onClick={loadForm}>Retry</Button>}</div>}{!csrf&&!formError?<p role="status">Loading staff form...</p>:<><input type="hidden" name="csrf_token" value={csrf}/><Label htmlFor="staff-name">Full Name <span className="staff-required" aria-hidden="true">*</span></Label><Input id="staff-name" name="full_name" value={name} onChange={e=>setName(e.target.value)} minLength={2} maxLength={150} required disabled={busy}/><Label htmlFor="staff-email">Email <span className="staff-required" aria-hidden="true">*</span></Label><Input id="staff-email" name="email" type="email" value={email} onChange={e=>setEmail(e.target.value)} maxLength={254} required disabled={busy}/><p className="staff-note">The new account starts as Pending Verification. The staff member sets a password and completes ID verification through a one-time enrollment link. It then moves to Pending Approval.</p></>}</div><DialogFooter className="staff-form-footer"><Button type="button" variant="outline" disabled={busy} onClick={()=>setAdd(false)}>Cancel</Button><Button type="submit" disabled={busy||!csrf}>{busy&&<LoaderCircle className="size-4 animate-spin"/>}Add and Generate Link</Button></DialogFooter></form></DialogContent></Dialog> <Sheet open={Boolean(drawer)} onOpenChange={open=>{if(!open&&!busy)setDrawer(null)}}><SheetContent className="staff-sheet" onCloseAutoFocus={restoreFocus}><SheetHeader><span className="staff-avatar staff-avatar-large">{initials(drawer?.name||'')}</span><SheetTitle>{account?.name||drawer?.name}</SheetTitle><SheetDescription>{account?.email||drawer?.email}</SheetDescription></SheetHeader><div className="staff-sheet-body">{detailError?<div role="alert" className="staff-error">{detailError}<Button variant="outline" onClick={()=>{setDetailError('');setDetailVersion(v=>v+1)}}>Retry</Button></div>:!account?<p role="status">Loading account details...</p>:<><p className="staff-email"><Mail size={15}/>{account.email}</p><Status value={account.status} label={account.label}/><dl className="staff-facts">{[['Role','Staff'],['Identity Verification',account.identity],['Verification Decision',account.identityDecision],['Created',account.created],['Last Sign-in',account.lastLogin],['Approved',`${account.approved}${account.approver ? ' by '+account.approver:''}`],['Last Status Change',`${account.changed}${account.changedBy?' by '+account.changedBy:''}`],['Reason',account.reason],['Enrollment Link',account.enrollment]].filter(([,value])=>value).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl><h3>Account Actions</h3><div className="staff-account-actions">{account.actions.map(action=><Button key={action.url} variant={['Reject Account','Deactivate Account'].includes(action.label)?'destructive':'outline'} disabled={busy} onClick={()=>drawer&&choose(drawer,action)}>{action.label}</Button>)}{!account.actions.length&&<p className="staff-secondary">No further actions are available for this account.</p>}</div><h3>Recent Activity</h3>{!account.activity.length?<p className="staff-secondary">No activity recorded yet.</p>:<ol className="staff-timeline">{account.activity.map((event,i)=><li key={i}><strong>{event.label}{!event.success?' - failed':''}</strong><p>{event.time}{event.actor?' - '+event.actor:''}</p>{event.detail&&<p>{event.detail}</p>}</li>)}</ol>}</>}</div><SheetFooter><Button variant="outline" asChild><a href={drawer?.detail}>Open Account Page<ArrowRight size={15}/></a></Button></SheetFooter></SheetContent></Sheet> <Dialog open={Boolean(operation)} onOpenChange={open=>{if(!open&&!busy)setOperation(null)}}><DialogContent className="staff-dialog staff-confirm-dialog" onCloseAutoFocus={restoreFocus} onEscapeKeyDown={event=>{if(busy)event.preventDefault()}} onPointerDownOutside={event=>{if(busy)event.preventDefault()}}><DialogHeader className="staff-confirm-header">{['Reject Account','Deactivate Account'].includes(operation?.action.label||'')&&<span className="staff-confirm-icon" aria-hidden="true"><UserX size={18}/></span>}<div className="staff-confirm-heading"><DialogTitle>{operation?.action.label}</DialogTitle><DialogDescription>{operation?.action.label==='Reject Account'?'Are you sure you want to reject this staff account? The staff member will not be able to sign in.':operation?.action.description}</DialogDescription></div></DialogHeader><form onSubmit={confirm}><div className="staff-form-body staff-confirm-body">{operation?.action.label==='Reject Account'&&<p className="staff-confirm-target">{operation.row.name}</p>}{actionError&&<p id="staff-reason-error" className="staff-error" role="alert">{actionError}</p>}{operation?.action.reason&&<><Label htmlFor="staff-reason">{operation.action.label==='Reject Account'?'Reason for Rejection *':operation.action.label==='Deactivate Account'?'Reason for Deactivation *':'Reason (Required)'}</Label><textarea id="staff-reason" className="staff-reason-input" name="reason" aria-invalid={Boolean(actionError)} aria-describedby={actionError?'staff-reason-error':undefined} rows={3} required minLength={operation.action.min} maxLength={operation.action.max} value={reason} onChange={e=>{setReason(e.target.value);if(actionError)setActionError('')}} placeholder={operation.action.label==='Reject Account'?'Enter the reason for rejecting this account...':undefined} disabled={busy}/></>}</div><DialogFooter className="staff-form-footer staff-confirm-footer"><Button type="button" variant="outline" disabled={busy} onClick={()=>setOperation(null)}>Cancel</Button><Button type="submit" variant={['Reject Account','Deactivate Account'].includes(operation?.action.label||'')?'destructive':'default'} disabled={busy}>{busy&&<LoaderCircle className="size-4 animate-spin"/>}{operation?.action.label==='Reject Account'||operation?.action.label==='Deactivate Account'?operation.action.label:'Confirm'}</Button></DialogFooter></form></DialogContent></Dialog> <EnrollmentDialog link={link} onClose={()=>setLink(null)} restoreFocus={restoreFocus}/> </>}
