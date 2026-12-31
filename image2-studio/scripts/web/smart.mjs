import { batchLimit, checkedConcurrency, checkedInterval, promptLimit, textByteLimit } from './options.mjs'

export const seriesMode = m => m === 'smart' || m === 'combined' || m === 'selling'
const valid = n => Number.isSafeInteger(n) && n > 0 && n <= batchLimit
const suggestions = [
  '主体全貌，正面主视觉', '侧面轮廓与比例', '局部特写，表现真实材质与纹理',
  '换角度展示结构细节', '自然使用场景中的完整主体', '背面细节', '俯视构图，表现整体形态',
  '低机位斜侧近景', '光影下的边缘与质感', '环境中的尺度与留白',
]
const trim = s => s.trim().replace(/^[，,：:、。;；\s]+|[，,：:、。;；\s]+$/gu,'')
const countWords = /(?:请|需要|一共|共|生成|输出|制作|做|画|给我|提供|设计|出|拍摄|拍){0,4}\s{0,5}(?:\d{1,6}|[一二两三四五六七八九十百]{1,6})\s{0,5}(?:张|幅|个画面|款海报)(?:独立的?|单独的?|不同的?)?/gu
const clean = s => trim(s.replace(countWords,'').replace(/(?:一套|一组|[多五四三九]宫格|多张|拼图|拼版|分屏|合集|组图|套图)/gu,''))
const numbered = /(?:第\s*(?:\d+|[一二三四五六七八九十]+)\s*(?:张|幅|图)|图\s*\d+(?=\s*[：:、.])|[①-⑳]|(?:^|[\n\s，,；;。:：])(?:[（(]\d+[）)]|\d+[.．、)）](?!\d)))\s*[：:、.．]?/gmu
const marker = /(?:分别|依次|各自)(?:是|为|展示|介绍|呈现|拍摄|表现|突出|强调|聚焦|体现|围绕|做|画|写|讲|拍)?|(?:主题|卖点|内容|场景|角度)(?:分别)?(?:是|为|包括)?\s*[：:]|包括|包含/u
const split = s => s.split(/[、，,；;\n|]+|(?:以及|和)(?=[^、，,；;\n|和与]{1,12}$)(?!光|谐|色|风)/u).map(trim).filter(Boolean)
export function layoutFor(text, count) {
  if (!valid(count)) throw Error('请填写有效的每组张数。')
  const raw = text.trim().replace(/\r/g,'')
  let common = raw, parts = [], suffix = ''
  const mark = marker.exec(raw)
  const indexed = raw.replace(numbered,'\u001e').split('\u001e')
  const hasNumbers=indexed.length>1
  if (indexed.length > 1) {
    common = indexed.shift().split(marker)[0]
    parts = indexed
  } else if (mark) {
    common = raw.slice(0,mark.index)
    parts = [raw.slice(mark.index+mark[0].length)]
  } else {
    const colon = raw.search(/[：:]/u)
    if (colon > 0 && split(raw.slice(colon+1)).length >= 2) {
      common = raw.slice(0,colon)
      parts = [raw.slice(colon+1)]
    } else if (count > 1) {
      const list = split(raw)
      const header=list.length>1 && (/详情图|主图|商品图|套图|海报|如[下图]|按顺序/u.test(list[0]) || !!list[0].match(countWords))
      if (list.length >= 2 && (/[、\n；;]/u.test(raw) || list.length === count || header && list.length>2)) {
        common = header ? list.shift() : ''
        parts = list
      }
    }
  }
  if (parts.length) {
    const last = parts.pop()
    const cut = last.search(/[。！\n；;]\s*(?:统一|风格|要求|背景|色调|所有|保持|整体风格|不要|禁止|每张|均为|全部)|[，,]\s*(?:统一|保持|风格|全部|不要|禁止|背景为|色调为)/u)
    if (cut >= 0) suffix = last.slice(cut+1)
    parts.push(cut < 0 ? last : last.slice(0,cut))
    if (!hasNumbers) parts = parts.flatMap(split)
  }
  common = clean([common,suffix].map(trim).filter(Boolean).join('。'))
  const topics = parts.map(p=>clean(p).replace(/\s*\n\s*/g,' ')).filter(Boolean)
  const listed = topics.length, seen=new Set(topics)
  for (let n=0; topics.length<count; n++) {
    const suggestion = suggestions[n%suggestions.length]
    const topic = n < suggestions.length ? suggestion : suggestion+'，调整取景距离和主体位置，构图变化 '+(n+1)
    if (!seen.has(topic)) topics.push(topic)
  }
  return {common, topics, listed}
}

export const guideText = '\n最后一张附件仅用于对齐本组的色调、光线、背景质感与版式。不要照搬其主题、文字或机位。主体细节以此前全部原始参考图为准。'
const single = '只创作一幅完整、独立、满画幅的图片。只展示当前主题，一个场景、一个连续构图。严禁拼图、宫格、多面板、分屏、缩略图、序号或其他主题。'
const consistency = '综合本组所有原始参考图，还原同一主体、配色、材质与比例。统一用光、背景、字体和版式。不得虚构功能、参数或文字。'

export function seriesPlan(input, fileCount) {
  if (input.mode==='selling') return sellingPlan(input,fileCount)
  const {mode,groups,copies=5,lock=true,style=''} = input
  if (!seriesMode(mode) || !Array.isArray(groups) || !valid(groups.length)) throw Error('请添加有效的分组。')
  if (!valid(copies) || typeof lock !== 'boolean' || typeof style !== 'string' || style.length > 2000)
    throw Error('请核对默认张数（1–5000）、风格和首图参考选项。')
  const smart = mode === 'smart', ranges=[], prompts=[], labels=[]
  const encoder = new TextEncoder()
  if (encoder.encode(JSON.stringify({groups,style})).length>6*textByteLimit)
    throw Error('分组输入超过 6 MiB，请分批生成。')
  let offset=0, bytes=0
  for (const [n,g] of groups.entries()) {
    const group=n+1, prefix='第 '+group+' 组'
    const text = typeof g?.prompt === 'string' ? g.prompt.trim() : ''
    if (!text || text.length>promptLimit) throw Error(prefix+'请填写 1–32000 字的提示词。')
    const count=g.copies === undefined ? copies : g.copies
    if (!valid(count) || count+prompts.length>batchLimit) throw Error('每组至少 1 张，整批最多 5000 张成品。')
    const guided=lock && count>1, max=guided ? 7 : 8
    if (!valid(g.references) || g.references>max)
      throw Error(prefix+'请添加 1–'+max+' 张共同参考图。'+(guided?'关闭首图参考可用 8 张。':''))
    offset+=g.references
    if (offset>batchLimit) throw Error('整批最多 5000 张参考图。')
    const ids=Array.from({length:g.references},(_,k)=>offset-g.references+k+1)
    const first=prompts.length+1
    let common=text, topics
    if (smart) {
      const parsed=layoutFor(text,count)
      common=g.common ?? parsed.common
      topics=g.themes ?? parsed.topics
      if (typeof common!=='string' || !Array.isArray(topics) || topics.length!==count)
        throw Error(prefix+'识别到 '+(topics?.length??0)+' 个主题，请调整本组张数或编辑逐张主题。')
    }
    ranges.push({group, references:g.references, copies:count, first, last:first+count-1})
    for (let k=0;k<count;k++) {
      const topic=smart ? topics[k] : ''
      if (smart && (typeof topic!=='string' || !topic.trim())) throw Error(prefix+'第 '+(k+1)+' 张缺少主题。')
      const prompt=[single,consistency,style.trim() && '整批风格：'+style.trim(),
        common.trim() && '共同要求：'+common.trim(),
        smart && '本图唯一主题：'+topic.trim(), '仅输出该画面，不附其他图。'].filter(Boolean).join('\n')
      if (prompt.length+guideText.length>promptLimit) throw Error(prefix+'提示词过长，请精简。')
      bytes+=encoder.encode(prompt).length
      if (bytes>6*textByteLimit) throw Error('展开后的提示词超过 6 MiB，请分批生成。')
      prompts.push(prompt)
      labels.push({prompt_group:group, reference_indices:ids, reference_index:ids[0],
        copy:k+1, group_size:count, smart_guide:guided})
    }
  }
  if (fileCount!==undefined && offset!==fileCount) throw Error('分组与实际参考图数量不符。')
  return {prompts, labels, ranges, total:prompts.length, concurrency:checkedConcurrency(input.concurrency),
    interval:checkedInterval(input.interval)}
}

export const dialogueModel='gpt-6.3-astra'
export function sellingPrompt(brief,count=6) {
  return [
    '请使用图像生成工具，为参考照片中的同一款商品制作一套 '+count+' 张独立的中文电商卖点主图。',
    '请自己观察全部照片，找出 '+count+' 个不同的可见设计特点，每个特点单独制作一张方形海报。不要编造材质、连接方式或性能。',
    '每图包含独有的简短中文大标题和一行小副标题，清楚展示该图对应的一个特点。整套统一背景、色调、字体与用光，文案置于上方留白，保持原商品款式、结构、配色与细节一致。未指定风格时按商品搭配。',
    brief,
    '请在当前这一轮回复里分别调用 image_generation 工具 '+count+' 次，每次只创作一张完整方图，给每次调用单独指定一个不同卖点和合适的角度。提交 '+count+' 个独立图片结果。禁止把多张图合在同一画布、拼图、宫格、分屏、缩略图和水印。不要仅给文字方案。'
  ].filter(Boolean).join('\n')
}
export function sellingPlan(input,fileCount) {
  const {groups,style='',copies=6}=input
  if (!Array.isArray(groups)||!groups.length||groups.length*6>batchLimit||copies!==6)
    throw Error('每组固定 6 张，整批最多 833 组。')
  if (typeof style!=='string'||style.length>2000) throw Error('整批风格最多 2000 字。')
  const prompts=[],labels=[],ranges=[]
  let offset=0,bytes=0
  for (const [n,g] of groups.entries()) {
    if (!valid(g?.references)||g.references>8) throw Error('第 '+(n+1)+' 组请添加同一款商品的 1–8 张参考图。')
    if (g.copies!==undefined&&g.copies!==6) throw Error('AI 卖点主图每组固定 6 张。')
    if (g.prompt!=null && typeof g.prompt!=='string') throw Error('请检查商品描述。')
    const note=g.prompt?.trim()||''
    if (note.length>4000) throw Error('每组补充要求最多 4000 字。')
    const brief=[style.trim()&&'整批风格：'+style.trim(),note&&'商品补充说明：'+note].filter(Boolean).join('\n') || '根据商品原图自动策划。'
    bytes+=new TextEncoder().encode(brief).length
    if(bytes>6*textByteLimit) throw Error('补充要求合计过长，请分批提交。')
    const ids=Array.from({length:g.references},()=>++offset)
    if(offset>batchLimit) throw Error('整批参考图最多 5000 张。')
    const first=prompts.length+1
    ranges.push({group:n+1,references:g.references,copies:6,first,last:first+5})
    for(let k=1;k<=6;k++){
      prompts.push(brief)
      labels.push({prompt_group:n+1,reference_indices:ids,reference_index:ids[0],copy:k,group_size:6})
    }
  }
  if(fileCount!==undefined&&offset!==fileCount) throw Error('分组与实际参考图数量不符。')
  return {prompts,labels,ranges,total:prompts.length,concurrency:checkedConcurrency(input.concurrency),interval:checkedInterval(input.interval)}
}
