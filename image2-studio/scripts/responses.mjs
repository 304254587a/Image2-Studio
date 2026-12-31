import { extract } from './images.mjs'
import { fail } from './gateway.mjs'
import sharp from 'sharp'
import { createHash } from 'node:crypto'
import { sellingPrompt, dialogueModel } from './web/smart.mjs'

// Parse output_item.done immediately. A final response.completed often repeats
// all six base64 strings. Split incrementally without rescanning the whole line.
async function* events(stream) {
  let parts=[], length=0
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    let from=0
    for (;;) {
      const end=chunk.indexOf('\n',from)
      const part=chunk.slice(from,end===-1 ? undefined : end)
      length+=part.length
      if (length>256*1024*1024) fail(502,'对话图片事件过大，请核对已保存文件。')
      parts.push(part)
      if (end===-1) break
      const line=parts.join('').trimEnd()
      parts=[]
      length=0
      from=end+1
      if (!line.startsWith('data:')) continue
      const value=line.slice(5).trim()
      if (value==='[DONE]') return
      if (value) yield JSON.parse(value)
    }
  }
  const line=parts.join('').trim()
  if (line.startsWith('data:') && line.slice(5).trim()!=='[DONE]') yield JSON.parse(line.slice(5))
}

export async function receiveImages(response, limit, save) {
  if (!response.ok) {
    await response.body?.cancel()
    const msg=({400:'对话模型或生图工具不可用，请核对模型权限。',401:'请检查 ChatGPT 授权。',403:'当前账号没有对话生图权限。',429:'对话生图达到用量或频率限制。'})[response.status]
    fail(response.status,msg || '对话生图接口异常，HTTP '+response.status+'。')
  }
  const calls=new Set(), digests=new Set()
  async function collect(item,slot) {
    if (item?.type!=='image_generation_call'||!item.result||item.status==='failed') return
    const id=item.id||('position-'+slot)
    if (calls.has(id) || digests.size>=limit) return
    calls.add(id)
    const {bytes,fmt}=extract({data:[{b64_json:item.result}]})
    const hash=createHash('sha256').update(bytes).digest('hex')
    if (digests.has(hash)) return
    const img=sharp(bytes,{limitInputPixels:64000000})
    const {width,height}=await img.metadata()
    if (!width || !height) fail(502,'未收到完整图片。')
    await img.clone().resize(32,32).toBuffer()
    const png=fmt==='png'?bytes:await img.png().toBuffer()
    const actual_size=width+'x'+height
    await save({bytes:png,fmt:'png',actual_size,source_size:actual_size,resized:false},digests.size)
    digests.add(hash)
  }
  async function finish(data) {
    for (const [idx,item] of (data?.output??[]).entries()) await collect(item,idx)
    if (data?.status!=='completed' || digests.size<limit)
      fail(502,'本轮只收到 '+digests.size+' / '+limit+' 张有效图片。已保留原图，请核对后再决定是否补发。')
    return digests.size
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    if (Number(response.headers.get('content-length'))>256*1024*1024) fail(502,'对话返回内容过大。')
    return finish(await response.json())
  }
  for await (const evt of events(response.body)) {
    if (evt.type==='response.output_item.done') await collect(evt.item,evt.output_index)
    if (evt.type==='response.completed') return finish(evt.response)
    if (evt.type==='response.incomplete'||evt.type==='response.failed'||evt.type==='error')
      fail(502,'对话提前结束。已保存的图片保留，未完成项请先核对用量。')
  }
  if (digests.size!==limit) fail(502,'对话流已中断。已保存的图片保留，未完成项请核对。')
  return digests.size
}

export function sellingTarget(connection) {
  if (!connection.ready || connection.active!=='codex' || !connection.gateway.ready || connection.gateway.pending)
    fail(409,'AI 卖点主图需要已连接的 ChatGPT 通道。')
  return connection.gateway
}

export async function requestSet(connection,refs,brief,count,signal,save) {
  const gw=sellingTarget(connection)
  const text=sellingPrompt(brief,count)
  const content=[{type:'input_text',text}]
  for (const ref of refs) content.push({type:'input_image',image_url:'data:image/'+ref.fmt+';base64,'+ref.bytes.toString('base64')})
  const body={model:dialogueModel,stream:true,store:false,parallel_tool_calls:true,
    tools:[{type:'image_generation',size:'1024x1024',output_format:'png'}],
    tool_choice:'auto',input:[{role:'user',content}]}
  const response=await fetch(gw.base+'/v1/responses',{method:'POST',redirect:'error',signal,
    headers:{Authorization:'Bearer '+gw.key,'Content-Type':'application/json'},body:JSON.stringify(body)})
  return receiveImages(response,count,save)
}
