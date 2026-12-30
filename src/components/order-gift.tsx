import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { Gift, Ticket, History, PartyPopper } from 'lucide-react'
import { isAxiosError } from 'axios'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { apiClient } from '@/lib/api/client'
import { appConfig } from '@/lib/config'
import { tokenStorage } from '@/lib/storage'

const base = '/api/v1/user/order-gift-draw/'
const field = 'h-10 w-full min-w-0 rounded-lg border bg-background px-3 text-sm focus-visible:outline-primary'
const mailStatus: Record<string, string> = {
  pending: '待发送', sending: '发送中', sent: '已发送', skipped: '已跳过', failed: '发送失败', none: '无需发送',
}
type Draw = { id: number; title: string; trade_no: string; prize: string | null; expires_at: number | null; mail: string }
type LogRow = Draw & { user_id: number; plan_id: number; created_at: number; code_id: number | null; status: number | null; attempts: number; ticket: number }
type Logs = { summary: string; rows: LogRow[]; more: boolean }
const formatTime = (unix: number) => new Date(unix * 1000).toLocaleString('zh-CN', { hour12: false })

function DrawLogs() {
  const [filter, setFilter] = useState({ number: '', plan: '', status: '', page: 1 })
  const logs = useQuery({
    queryKey: ['order-gift-logs', filter], gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const { data } = await apiClient.get<Logs>(base + 'logs', { params: filter, signal, timeout: 10000 })
      if (!Array.isArray(data?.rows)) throw new Error('未获取到日志')
      return data
    },
  })
  return <div className='space-y-3 text-sm'>
    <form className='grid grid-cols-2 gap-2' onSubmit={event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      setFilter({ number: String(form.get('number')).trim(), plan: String(form.get('plan')), status: String(form.get('status')), page: 1 })
    }}>
      <input className={field} name='number' aria-label='订单号或用户 ID' placeholder='订单号 / 用户 ID' maxLength={100} />
      <input className={field} name='plan' type='number' min='1' aria-label='套餐 ID' placeholder='套餐 ID' />
      <select className={field} name='status' aria-label='记录类型'>
        <option value=''>全部结果</option><option value='won'>已中奖</option><option value='miss'>未中奖</option>
        <option value='failed'>邮件失败</option><option value='used'>已兑换</option>
      </select>
      <Button type='submit'>查询</Button>
    </form>
    <p className='rounded-lg bg-muted p-3'>{logs.isError ? '查询失败，请检查权限和插件状态' : logs.data?.summary ?? '查询中…'}</p>
    <div className='max-h-[40dvh] divide-y overflow-y-auto'>
      {logs.data?.rows.length === 0 && <p className='py-5 text-center text-muted-foreground'>没有符合条件的记录</p>}
      {logs.data?.rows.map(row => <div key={row.id} className='space-y-1 py-3 text-xs text-muted-foreground'>
        <p className='font-medium text-foreground'>{row.title} · {row.prize ?? '未中奖'}</p>
        <p className='break-all'>订单 {row.trade_no} · 用户 {row.user_id} · 套餐 {row.plan_id}</p>
        <p>{formatTime(row.created_at)} · 抽签 {row.ticket}/10000</p>
        {row.code_id && <p>礼品卡 #{row.code_id} · {row.status === null ? '已移除' : row.status === 0 && Number(row.expires_at) * 1000 < Date.now() ? '已过期' : ['未使用', '已使用', '已过期', '已停用'][row.status]} · 邮件{mailStatus[row.mail]}（{row.attempts} 次）</p>}
      </div>)}
    </div>
    <div className='flex items-center justify-between'>
      <Button variant='outline' disabled={filter.page <= 1} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>上一页</Button>
      <span>第 {filter.page} 页</span>
      <Button variant='outline' disabled={!logs.data?.more} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>下一页</Button>
    </div>
  </div>
}

export function OrderGift() {
  const client = useQueryClient()
  const { pathname } = useLocation()
  const [view, setView] = useState<'redeem' | 'logs' | null>(null)
  const [hidden, setHidden] = useState<number>()
  const [code, setCode] = useState('')
  const pending = useQuery({
    queryKey: ['order-gift-pending'], enabled: !appConfig.enableMock && !!tokenStorage.get(),
    gcTime: 0, retry: false, refetchOnWindowFocus: 'always', refetchOnMount: 'always',
    refetchInterval: pathname === '/orders' ? 5000 : 60000,
    queryFn: async ({ signal }) => {
      const { data } = await apiClient.get<{ admin: boolean; draw: Draw | null }>(base + 'pending', { signal, timeout: 8000 })
      if (typeof data?.admin !== 'boolean') throw new Error('抽奖服务暂不可用')
      return data
    },
  })
  useEffect(() => {
    const check = () => { if (!appConfig.enableMock) void client.invalidateQueries({ queryKey: ['order-gift-pending'] }) }
    window.addEventListener('order-gift-paid', check)
    check()
    return () => window.removeEventListener('order-gift-paid', check)
  }, [client, pathname])
  const draw = pending.data?.draw
  const show = !!draw && draw.id !== hidden && !view
  const dismiss = () => {
    if (!draw) return
    setHidden(draw.id)
    void apiClient.post(base + 'seen', { id: draw.id }, { timeout: 8000 }).then(() => pending.refetch()).catch(() => toast.error('确认失败，下次登录时可能再次提醒'))
  }
  const redeem = useMutation({
    retry: false,
    mutationFn: async () => {
      if (appConfig.enableMock) throw new Error('演示模式不支持兑换')
      const { data } = await apiClient.post<{ name: string; rewards: Record<string, number> }>(base + 'redeem', { code: code.trim() }, { timeout: 15000 })
      if (!data?.rewards) throw new Error('未能确认兑换结果，请核对账户')
      return data
    },
    onSuccess: data => {
      setCode('')
      setView(null)
      toast.success('兑换成功 · ' + data.name)
      void client.invalidateQueries()
    },
    onError: error => toast.error(isAxiosError(error) ? error.response?.data?.message ?? '未能确认兑换结果，请先核对账户' : error.message),
  })
  return <>
    <Button variant='outline' size='icon' aria-label='兑换码' className='size-9 rounded-full md:w-auto md:gap-2 md:px-3' onClick={() => setView('redeem')}>
      <Ticket className='size-4' /><span className='hidden md:inline'>兑换码</span>
    </Button>
    {show && <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
      <DialogContent className='max-w-sm space-y-3 text-center'>
        <div className='mx-auto grid size-12 place-items-center rounded-full bg-primary/10 text-primary'>{draw.prize ? <PartyPopper /> : <Gift />}</div>
        <DialogTitle className='break-words'>{draw.title}</DialogTitle>
        <DialogDescription>订单尾号 {draw.trade_no.slice(-6)} · 抽奖结果</DialogDescription>
        <p className='break-words text-lg font-semibold'>{draw.prize ? '恭喜获得 ' + draw.prize : '本次未中奖，谢谢参与'}</p>
        {draw.prize && <p className='text-sm text-muted-foreground'>{draw.mail === 'failed' || draw.mail === 'skipped' ? '邮件未发出，如未领取请联系客服。' : '兑换码将发送至账号邮箱，请留意收件箱及垃圾邮件。'}<br />有效期至 {formatTime(Number(draw.expires_at))}（当地时间）</p>}
        <Button className='w-full' onClick={dismiss}>知道了</Button>
      </DialogContent>
    </Dialog>}
    <Dialog open={!!view} onOpenChange={open => { if (!open && !redeem.isPending) { setView(null); setCode('') } }}>
      <DialogContent className='max-h-[92dvh] overflow-y-auto'>
        <DialogTitle className='flex items-center gap-2'><Gift className='size-5' />{view === 'logs' ? '抽奖日志' : '兑换礼品卡'}</DialogTitle>
        <DialogDescription className='mb-5 mt-2'>{view === 'logs' ? '活动状态与订单记录，仅管理员可见。' : '输入礼品卡兑换码，奖励将直接到账当前账号。'}</DialogDescription>
        {view === 'logs' && pending.data?.admin ? <DrawLogs /> : <form className='space-y-4' onSubmit={event => { event.preventDefault(); if (!redeem.isPending) redeem.mutate() }}>
          <input className={field} aria-label='礼品卡兑换码' placeholder='粘贴兑换码' autoComplete='off' value={code} onChange={event => setCode(event.target.value)} required minLength={8} maxLength={32} disabled={redeem.isPending} />
          <Button type='submit' className='w-full' disabled={redeem.isPending || code.trim().length < 8}>{redeem.isPending ? '兑换中…' : '确认兑换'}</Button>
        </form>}
        {pending.data?.admin && <Button variant='ghost' className='mt-3 w-full' disabled={redeem.isPending} onClick={() => setView(view === 'logs' ? 'redeem' : 'logs')}><History className='size-4' />{view === 'logs' ? '返回兑换' : '抽奖日志'}</Button>}
      </DialogContent>
    </Dialog>
  </>
}
