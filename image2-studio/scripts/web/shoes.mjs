// One plan for the local preview and server. Only the server expands each set into jobs.
import { batchLimit, checkedConcurrency, checkedInterval } from './options.mjs'

export const scenes = [
  ['街角散步', '浅灰石板街角、米白墙面，上午柔光', '浅蓝直筒牛仔裤、白色短袜、米色衬衫', '浅蓝牛仔裤的裤脚刚好落在鞋口上方，侧面一看，鞋子的轮廓就很清楚。'],
  ['窗边日常', '原木地板、白纱帘与木椅，窗边漫射光', '燕麦色针织上衣、米白九分裤、浅灰短袜', '窗边这组走的是浅色搭配，米白裤子配浅灰袜子，视线自然就落在鞋上。'],
  ['公园小径', '绿荫步道与低矮石凳，树影柔和', '深绿轻便夹克、卡其直筒长裤、白袜', '这身用卡其长裤搭白袜，走起来露出一点袜边，很适合公园里的随拍。'],
  ['简约影棚', '暖灰无缝影棚、浅灰方凳，左侧柔光箱', '炭灰西装长裤、黑色短袜、白衬衫', '用深灰长裤压住画面，背景也选得很简单，正面和侧面的鞋型都能看清。'],
  ['咖啡店外', '奶油色外墙与木质长凳，午后侧光', '深蓝牛仔九分裤、米色短袜、焦糖色针织衫', '深蓝牛仔裤搭米色短袜，坐下时裤脚微微提起，正好能看到鞋口的细节。'],
  ['城市广场', '浅色水磨石广场、简洁建筑立面，阴天柔光', '黑色运动长裤、白色中筒袜、灰色卫衣', '黑色运动裤和白袜搭在一起很利落，换个低一点的角度看，鞋底线条更明显。'],
]

const spareCaptions = [
  '同一双鞋，斜着看更容易看清鞋头，转到侧面又能看到鞋底的弧线。把两个角度放一起就直观多了。',
  '想看上脚比例的话，可以先看站姿，再看迈步的那张。裤脚和鞋口之间的距离一眼就能看清。',
  '这组把鞋面和后跟也拍进来了。正面看轮廓，转过来看细节，搭配起来是什么感觉就更好想象了。',
  '同一套穿搭换了几个角度，俯拍能看到鞋面的线条，侧面那张更适合看整双鞋的比例。',
  '这一组从站着拍到转身，鞋头、侧边和后跟都能看到。想挑搭配的话，可以先看最后一张。',
]
export function captionText(style, number, scene) {
  const cycle = scene === -1 ? Math.floor((number-1)/scenes.length) : number-1
  const choice = cycle % (spareCaptions.length + 1)
  return choice === 0 ? scenes[style][3] : spareCaptions[choice-1]
}

export const angles = [
  ['斜前方', '双脚自然错开站立，从斜前方四十五度低机位拍摄，展示完整鞋型与穿搭'],
  ['正侧面', '自然迈出一步，鞋外侧正对镜头，近地平视，突出侧面轮廓'],
  ['鞋面俯拍', '两脚平行，略微错开，斜上方俯拍，展示鞋头和鞋面细节'],
  ['后跟特写', '一脚稍向后轻抬脚跟，后侧四十五度近摄，展示后跟和鞋底边缘'],
  ['自然转身', '自然转身，一脚稍向外侧，膝盖以下中近景，展示两只鞋的整体搭配'],
]
export const sizes = ['1440x1920', '1600x1600']
export const sizeLabel = (s) => s === sizes[0] ? '竖版 3:4' : '方图 1:1'
export const pad = (n) => String(n).padStart(3, '0')
export function shoePlan(input, files) {
  const { portrait, square, together, captions, trim, scene, extra } = input.shoes ?? {}
  const concurrency = checkedConcurrency(input.concurrency)
  const interval = checkedInterval(input.interval)
  if (![portrait, square].every(n => Number.isInteger(n) && n >= 0 && n <= batchLimit / 5))
    throw Error('每种尺寸请填写 0–1000 之间的整数套数。')
  if (![together, captions, trim].every(v => typeof v === 'boolean') ||
      !Number.isInteger(scene) || scene < -1 || scene >= scenes.length ||
      typeof extra !== 'string' || extra.length > 500)
    throw Error('请核对分组、场景和补充要求。')
  if (!files) throw Error('请先上传白底图。')
  if (together && files > 7) throw Error('同款最多 7 张底图，另留 1 个位置给本套首图。')
  const groups=input.shoes.groups
  let offset=0
  if (groups!==undefined) {
    if (together || !Array.isArray(groups) || !groups.length || groups.length>1000)
      throw Error('请按鞋款添加分组，每款独立使用组内全部白底图。')
    for (const [i,g] of groups.entries()) {
      if (!Number.isInteger(g?.references) || g.references<1 || g.references>7)
        throw Error('第 '+(i+1)+' 款请上传 1–7 张同款白底图。')
      if (typeof g.extra!=='string' || g.extra.length>500) throw Error('每款补充要求限 500 字。')
      offset+=g.references
    }
    if (offset!==files) throw Error('分组和底图数量不符。')
  }
  const products = groups?.length ?? (together ? 1 : files)
  const per = portrait + square
  if (!per) throw Error('请至少选择 1 套竖版或方图。')
  const total = products * per * angles.length
  if (total > batchLimit) throw Error('本批超过 5000 张，请减少底图或套数。')
  const sets = []
  offset=0
  for (let product = 1; product <= products; product++) {
    const g=groups?.[product-1]
    const indices=g ? Array.from({length:g.references},()=>++offset) : undefined
    for (let n = 0; n < per; n++) {
      const number = sets.length + 1
      const size = sizes[Number(n >= portrait)]
      const style = scene === -1 ? (number - 1) % scenes.length : scene
      const first = (number - 1) * 5 + 1
      sets.push({ number, product, style, size, first, last: first + 4, indices })
    }
  }
  return {
    sets, total, products, per, concurrency, interval,
    config: { portrait, square, together, captions, trim, scene, extra: extra.trim(), groups },
  }
}

export function shoePrompt(set, k, extra) {
  const [, place, outfit] = scenes[set.style]
  return [
    '真实的鞋类上脚商品摄影，单幅照片，成年模特，画面以膝盖以下和鞋子为主。',
    '白底参考图均为同款鞋，严格保留鞋型、配色、标识位置、鞋底、材质纹理和缝线，左右脚正确自然。',
    '场景：' + place + '。着装：' + outfit + '。',
    '本张动作与机位：' + angles[k][1] + '。双鞋完整，四周保留至少一成安全空间，避免裁脚。',
    set.size === sizes[0] ? '适合竖版 3:4 中心裁切。' : '方形构图。',
    '不要拼图、分镜、额外文字或水印。', extra && '补充要求：' + extra,
  ].filter(Boolean).join('')
}
