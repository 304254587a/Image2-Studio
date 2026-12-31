---
name: image2-studio
description: 在 Windows 上操作本机 Image 2 Studio 生图工作台。用户指定 Image 2 Studio、image2 工作台、用本机 ChatGPT 网关生图、AI 卖点主图、自动看图策划六张独立电商图、对话生图、智能拆图、智能套图、多组共同参考、分组共图、按卖点生成独立图片、鞋类上脚、分组逐图、一条提示词配多张图且每张图分别出多张、鞋类套图、白底图生成上脚照、鞋子多角度套图与搭配文案、导入提示词 TXT、粘贴 Excel 或 WPS 表格、CSV 与 TSV 批量导入、提示词模板、批量替换变量、拖动图片排序、一条提示词搭配多张参考图、多图一词、参考图生成、图生图、并发配图、逐行配图、选择图片文件夹按文件名数字顺序匹配 TXT、大型任务自动分段、逐张校验与压缩、修复异常参考图、预览和调整对应关系、同词多图、逐行批量生图、指定日期和时间单次定时生成、固定或随机生图间隔、限流自动降并发与恢复、自定义批量并发数、每行多图、预览清单、按行去重、断点续跑、重启后继续批次、暂停继续、重试失败图片、下载一批图片 ZIP 或按编号下载原图时使用。可启动外部浏览器、检查系统代理和模型、按选定尺寸生成 PNG、JPEG 或 WebP。未指定工作台的普通绘图请求无需启动此服务。
---

# Image 2 Studio

## 从用户意图选择操作

从本文件所在目录解析脚本路径。在其他工作目录执行时，把脚本换成绝对路径。生成输入和输出始终使用当前任务目录的绝对路径，避免将用户文件写进技能目录。运行环境为 Windows x64、Node.js 22.16 或更高版本。随包提供图像处理依赖，请保留 `node_modules`。

1. 初次使用、连接排查或生成前，运行 `node scripts/check.mjs`。它只检查本机环境和已有服务。只要求查状态时，报告结果即可。只做离线自检可加 `--offline`。
2. 用户要打开界面时，运行 `node scripts/studio.mjs`。它会复用同版本服务，默认在外部 Chrome、Edge 或系统默认浏览器打开。尚未运行时使用能保持运行的终端，启动后再检查状态。若请求生成且检查返回 `service: stopped`，运行 `node scripts/studio.mjs --no-open`，在另一个终端重新检查后再提交。用户也能双击 `Start.cmd`。端口 4183 已被其他服务或旧版本占用时保留原进程和任务，说明冲突。
3. 若请求找回或续跑批次且服务未启动，运行 `node scripts/studio.mjs --no-open` 并等待工作台恢复连接。然后使用 batches、progress 查询本机记录。需要查找单图时再核对当前任务已保存的图片。
4. 未连接且用户需要登录或生成时，打开工作台，引导用户在“账号登录”中亲自授权或输入密钥。不要在聊天中索取、展示或转发账号密码、密钥、授权链接、验证码、回调地址或授权文件。完成后重新检查连接。

## 通道与模型

- 本机工作台和客户端的新任务默认使用 `gpt-image-2.6-sunburst` 和 `max`。未指定时，省略 `--model` 和 `--quality` 即可沿用。手动选择和历史批次沿用各自的参数。

- ChatGPT 对应 `codex`，官方 API Key 对应 `key`。按用户指定的通道工作。不要自动切换账号或计费渠道。只要求打开、检查或预览时，不提交生成。
- ChatGPT 使用第三方 CLIProxyAPI 8.1.43，缺少缓存时会从 GitHub 下载并校验。启动网关时自动读取 Windows 系统代理，`system` 表示使用系统代理，`direct` 表示按系统设置直连。回调使用 localhost 的 1455 端口。工作台会尝试恢复本机已有授权。退出 ChatGPT 会移除当前工作台的授权，按用户意愿操作。
- `node scripts/client.mjs models` 列出模型。`models_reported` 为 false 表示本机预设。指定模型不可用时告知用户，不自行改用其他模型。官方 Key 只在当前服务进程中使用。

## 生成一张并交付

只在用户要求实际生成、且提示词可发送给所选服务时提交。读取用户指定的 UTF-8 TXT，单图和同词多图模式下整份作为一条提示词。若提示词来自聊天，将它写入当前任务工作目录下的临时 UTF-8 TXT。TXT 总量上限为 1 MiB，单条提示词最多 32,000 个 UTF-16 代码单元。

在 PowerShell 中使用实际的输入和输出绝对路径替换示例变量。示例适用于已连接的 ChatGPT 通道。若用户选择已连接的官方 API Key 通道，将 `--provider codex` 换成 `--provider key`。

```powershell
node scripts/client.mjs generate --provider codex --file "$promptPath" --out "$outputPath" --size 1024x1024
```

- 输出用已存在的目录和未占用的文件名，扩展名选 .png、.jpg、.jpeg 或 .webp。透明背景用 `--background transparent`，搭配 PNG 或 WebP。
- 各模型支持 1024x1024、1536x1024、1024x1536 和 auto。2.5 与 2.6 系列额外支持 1536x864、864x1536 和 xhigh、max 质量。固定尺寸会等比缩放，必要时居中裁切。需要保留上游构图和尺寸时用 `--size auto`。
- 成功后验证文件格式、非零大小和实际尺寸，向用户交付图片及文件链接。若发生裁切，说明可再下载上游原图。不要在回复中输出本地调用密钥。

## AI 卖点主图

适用于「一段话自动看图策划六张不同卖点的电商方图」「多款分组各出六张带中文文案的主图」。选择「图片生成 → 一条提示词或多条提示词 → 智能套图 → AI 卖点主图」。每组对应一个商品，上传同一款的 1–8 张参考图。可不填商品描述或整批风格。多款用“添加一组”，默认按组依次生成，可调整组间并发和间隔。每组目标 6 张，整批最多 833 组。

只使用当前已连接的 ChatGPT 通道，经 CLIProxyAPI 8.1.43 向 /v1/responses 发送每组的全部图片和一段提示词，使用 gpt-6.3-astra 调用 image_generation。每组一条对话请求，目标调用六次生图工具，会消耗相应用量。对话模型和生图工具的可用性取决于账号。每次工具完成后按组内顺序保存独立 PNG，按 1024 × 1024 请求并保留上游原始像素。不同组不共享商品图片。需要自定义张数或逐张指定主题时改用“通用主题”。

命令行模式为 selling。将分组信息写为 UTF-8 JSON，references 用绝对路径。每组 prompt 仅填写该款补充要求，可以省略。不要用上一个模式残留的张数、尺寸或模型参数。

~~~json
{"style":"奶油可可色，柔窗光，深棕标题","groups":[
  {"references":["D:/pics/a.png","D:/pics/b.png"]},
  {"references":["D:/pics/c.png"],"prompt":"保留鞋面纹理，不加促销标语"}
]}
~~~

~~~powershell
node scripts/client.mjs plan --mode selling --file "$groupFile" --show-prompts
node scripts/client.mjs batch --mode selling --file "$groupFile" --provider codex --request-id "$requestId"
~~~

每次实际提交前按用户授权核对商品原图、组数、目标张数和通道，给不同批次分配新的唯一请求编号。只预览时用 plan。不要把图片数量直接作为独立对话数量。查看某张成品时可从同组缩略图切换。暂停或结束批次会等待在途对话收尾。缺图、流中断或结果不确定时先核对已保存图片和用量，不自动重新提交。手动补发是新的对话，可能重复卖点。模型可能少出图、出拼图或误判材质与功能，使用前请核对原图、中文和商品事实。

## 智能套图与分组共图

网页顶层按提示词数量组织。单条提示词可直接生成单张或同词多图，多条提示词可逐行生成、分组共图或分组逐图。两处都可以打开「智能套图」。通用主题中添加一组会转到多条提示词。分组共图、智能套图、分组逐图和分款鞋类共用分组参考图；切换时核对图片、提示词、张数和预览再提交。

- 一组多张图是同一主体，要求整套不同卖点或角度分别出独立文件，选「智能套图 → 通用主题」，使用 smart。每组只需一段话。按“分别展示”、编号或清单就地分配主题，没写全时用通用拍摄角度补足，不调用文字模型。用“整批风格”写所有图片共用的要求，避免把多项卖点放进共同要求。可在“逐张主题”核对和调整，每行一个画面。某组分配的主题过多时，改张数或编辑主题再提交。
- 所有组内参考图共同参与，每次同一个画面要求、希望多出几个版本时，选「多条提示词 → 分组共图」，使用 combined。若每次只能使用一张参考图，使用 separate。
- 两种共图模式每组各生成指定张数，单组留空跟随默认。每张成品单独发起请求并独立编号。默认后续图片附本组第一张成功图作为风格参考，每组上传 1–7 张。关闭该选项最多 8 张。统一风格是引导，模型仍可能出现风格偏差或拼图。不要自动花费额度重试。
- 鞋类上脚为智能套图预设。单条提示词可每张一款或同款多角度。多条提示词下一组一款，组内 1–7 张白底图共同参与，单组上脚要求不超过 500 字。竖版和方图按套数计算，每套固定五个机位，首图按套独立。选配文时整套成功后保存一条本地模板文案。

命令行使用 UTF-8 JSON。references 填本机图片绝对路径数组。copies 是整批默认每组张数，组内可覆盖，主题数按张数栏计算。需要精确控制时可给每组填 common 和 themes，themes 长度与本组成品数相同。以下两组共 7 张。

~~~json
{"copies":5,"lock":true,"style":"米白背景、左上柔光","groups":[
  {"prompt":"童鞋，分别展示鞋底、鞋头、魔术贴、鞋身、整体外观","references":["D:/pics/a.png","D:/pics/b.png"]},
  {"prompt":"背包，分别展示正面、背面","references":["D:/pics/c.png"],"copies":2}
]}
~~~

~~~powershell
node scripts/client.mjs plan --mode smart --file "$groupFile" --show-prompts
node scripts/client.mjs plan --mode combined --file "$variationFile"
node scripts/client.mjs plan --mode shoes --file "$shoeFile" --portrait 1 --square 1 --captions
~~~

分款鞋类的 JSON 只需 groups，每组用 references 和 prompt 填写白底图与本款补充要求，尺寸和套数由命令参数指定，不与 --together、--reference 同用。预览时核对成品数量、分组、参考图编号、逐张内容。用户要求实际生成时用相同配置把 plan 换成 batch，移除 --show-prompts，指定当前 --provider 和唯一 --request-id。提交后用 progress、pause、resume、retry 和 zip 管理。不要重复提交同一批。

## 分组逐图

需要一条提示词配多张参考图、每张图分别生成多张时，使用「图片生成 → 多条提示词 → 分组逐图」。每组只填一条提示词，可换行。添加图片或选择文件夹，文件夹只取顶层图片并按文件名数字排序。再点「添加一组」配置下一组。默认每图生成 1 张，可统一调整，每组也可单独填写每图张数。留空跟随默认值，「全部使用默认值」可撤销各组单独的张数。提交前展开编号清单核对。每次请求只带当前一张参考图和对应组的文字，每张成品单独请求。整批最多 5000 张。所有参考图合并用于一张成品的需求仍走多图一词。

命令行使用 plan 或 batch --mode separate。TXT 每个非空行一组，CSV、TSV 可用 --prompt-column。--reference-counts 指每组输入图片数量，--copies 是默认每图成品张数，--group-copies 按组顺序设置每图张数。多个 --reference 按输入顺序分组，也可用 --reference-dir 读取一个按文件名数字排序的文件夹。文件夹或多组模式需指定 --reference-counts。下面的示例为两条提示词、五张图，前 3 张每图出 2 张，后 2 张每图出 4 张，共 14 张。

```powershell
node scripts/client.mjs plan --mode separate --file "$promptPath" --reference-dir "$imageDir" --reference-counts 3,2 --copies 2 --group-copies 2,4
```

预览不提交，先检查 ready、reference_mapping 及每组的 first 和 last。实际生成时使用原参数将 plan 改为 batch，加 --provider 和唯一 --request-id，文件夹模式附上 --reference-check 预览校验值。并发、定时、间隔、断点、下载与失败重试沿用现有队列。图片在实际执行时按需解码。

## 鞋类套图

网页在「图片生成 → 智能套图 → 鞋类上脚」中上传静态 PNG、JPG 或 WebP 白底图。默认每张一款，也可以选择同款多角度，最多 7 张底图。自动裁边只在本机处理附件副本，白色边缘不清晰时可能保留原图。可关闭自动裁边。两种尺寸的套数分别填写，0 表示不选。每款默认竖版 1 套、方图 0 套，合计最多 5000 张。3 张每款各选两种尺寸各 1 套为 30 张，同款多角度为 10 张。先核对底图分组、每款套数、总张数及账号，只有用户明确要求生成才提交。

每套拍摄斜前方、正侧面、鞋面俯拍、后跟和转身。默认轮换六个场景，也可固定。先生成一张，再把本套首张成功图和底图一起发给同一通道，辅助保持模特、场景、服装一致，实际效果受模型影响。竖版请求 1024x1536 后本地等比放大并居中裁切到 1440x1920，方图请求 1024x1024 后放大到 1600x1600。每套 5 张齐全后，可选的本地模板搭配文案随图片保存为 TXT 并加入 ZIP，不调用文字模型。配文按场景和套序轮换，较大批次可能重复。

下面的 plan 仅在本机预览，重复 --reference 添加底图。默认每张一款，添加 --together 表示同款。--captions 启用配文，--no-trim 关闭裁边。可加 --scene 街角散步 或 --extra "补充要求"。只要方图时使用 --portrait 0 --square 1。

\`\`\`powershell
node scripts/client.mjs plan --mode shoes --reference "$imageA" --reference "$imageB" --portrait 1 --square 1 --captions
\`\`\`

按 reference_mapping 核对顺序，图片在实际执行时解码。获准提交后把 plan 改为 batch，加 --provider 指定当前通道和 --request-id 指定唯一批次请求号。不要传 --file、--size、--count 或 --copies。定时、间隔、并发、暂停、恢复与重试沿用批次流程。

## 参考图和并发配图

用户要按指定图片生成、参考同一角色或风格、逐行配图、图生图时使用。网页在提示词下添加或拖入图片，用左右箭头调整顺序，展开清单核对映射。未选择参考图时仍走原文生图接口。使用参考图时，工作台把对应图片和提示词发到用户选择的通道，调用图片编辑接口。仅使用用户指定且可发送的图片。仅要求查看、排序或预览时只运行 plan，不上传至生图服务。

单图 generate 和批量 batch、plan 都可重复指定 `--reference "图片绝对路径"`，按参数顺序编号。支持静态 PNG、JPEG、WebP，每张最多 6400 万像素，批量按单张 128 MiB 校验。单图 generate 的附件合计仍为 32 MiB。超过 10 MiB 或 2400 万像素时会在本机按原比例制作长边最多 3072 像素的 WebP 附件副本，不修改原图或成品尺寸。工作台使用通用上传文件名。用户要求保留的细节和希望改变的内容应在提示词中写明。

用户说“多张图套用同一条提示词，每张单独出图”时优先选分组逐图。用户说“一张图配多条提示词”时用 `--mode lines --reference-mode shared`，同一张图片只写一次 `--reference`。用户说“每条提示词有自己的图”时用 `--mode lines --reference-mode line`，按实际保留的提示词顺序依次传图。每条需要多张成品时加 `--copies`，无需重复添加那张图。网页选“逐行生成”，再选“整批共用”或“逐行配图”。逐行配图可在清单直接选图、替换，也可一次选多张。提交前核对预览中的文件名和缩略图。

- `--reference-mode shared` 默认共用，单张或整批的每个请求都使用所选全部参考图，最多 8 张。
- `--reference-mode line` 仅适用于逐行生成。按去掉空行和可选去重后的提示词顺序分配，每条一张，每行的多次生成共用对应参考图。
- `--reference-mode output` 按成品编号分配，一张成品对应一张参考图。适用于两种批量模式。逐行和逐张模式一次最多 5000 张。数量须匹配清单，不自动补齐或循环。按原顺序构建参数，不根据完成顺序重新排序。

```powershell
node scripts/client.mjs generate --provider codex --file "$promptPath" --reference "$imageA" --out "$outputPath" --size 1536x1024
node scripts/client.mjs plan --mode lines --file "$promptPath" --reference-mode shared --reference "$imageA" --concurrency 2
node scripts/client.mjs plan --mode lines --file "$promptPath" --copies 2 --reference-mode line --reference "$imageA" --reference "$imageB" --concurrency 2
node scripts/client.mjs batch --mode lines --file "$promptPath" --copies 2 --reference-mode line --reference "$imageA" --reference "$imageB" --provider codex --concurrency 2 --interval 5 --size 1536x1024
```

以上命令独立使用。后两例假定清单有两条提示词。用 plan 的 reference_mapping 核对每条的源行号、成品范围和参考图序号，用 reference_files 查看已知尺寸或待处理状态。先查看 reference_indices、reference_count 和清单，再按用户意图提交一次。每个并发请求分别携带所需图片，生成和重试可能消耗额度。工作台把批次使用的参考图加密存于本机 checkpoints 目录中，仅可在原账号恢复。不要单独移动 .refs 文件。暂停、重启、限流和失败重试都沿用原配图，resume 和 retry 不附新图。缺失或损坏时先恢复原断点，禁止改为纯文字重发。整批无需继续、重试或核对时会删除缓存，原图不受影响。普通批次 ZIP 只含图片，鞋类套图可附完整套图的 TXT 配文。

### 从表格导入与批量替换变量

网页点击“表格导入”，可直接粘贴 Excel、WPS 的单元格，选择 UTF-8 CSV、TSV，或用“空行分段”粘贴多个段落。检查表头、提示词列和前五条预览后应用。跳过空行，单元格内或同段中的换行合并为空格。多行 TXT 自动切换为逐行生成。如需把多行当成一条提示词，手动切回同词多图。

提示词模板用双花括号，如 `{{主体}}在{{地点}}，{{风格}}`。每个变量一行一个值，按同行配对，单个值共用。例如主体为小猫、小兔两行，地点为窗台、草地两行，风格只有水彩，则展开两条。多值数量须一致。网页可以选中提示词中的文字再插入变量。只有主动点击保存模板才会把模板和变量值保存到当前浏览器，参考图不保存在模板中。共用电脑上避免保存敏感内容。

Skill 用 `plan` 和 `batch` 的 `--mode lines --file` 读取 TXT、CSV 或 TSV。表格自动识别“提示词”或 prompt 列，指定其他表头用 `--prompt-column "描述"`。使用模板时传模板 TXT 和 `--variables` 文件，可用带变量名表头的 CSV、TSV，或 UTF-8 JSON 对象，例如 `{"主体":["小猫","小兔"],"地点":["窗台","草地"],"风格":"水彩"}`。文件及展开结果各不超过 1 MiB，单条不超过 32,000 字符。仅在需要核对展开内容时给 plan 加 `--show-prompts`，默认不输出文字。先展开，再按用户要求去重、配图与生成多份。按展开后的有效提示词数核对图片。

### 一条提示词配多张图片

如果每条提示词要把多张图一起作为输入，选“多图一词”。例如 2 条提示词分别用 2 张、3 张图，填写 `2,3`，5 张图按预览顺序分组。每条生成多份时复用对应整组图片。只有一条提示词时，留空会使用全部已选图片。多条默认每组 2 张。每组 1–8 张，总计最多 5000 张。不同组间、逐行清单和缩略图之间都可以拖动换位。外部图片可以拖入空位，缺图可直接定位。提交前以清单为准。

Skill 对应 `--reference-mode group --reference-counts 2,3`，每组相同时只写一个数字。按顺序重复传 `--reference`，也可在逐行模式中使用 `--reference-dir` 按数字排序。`--reference-order` 在分组前调整文件夹图片顺序。用 plan 核对 reference_mapping、reference_indices 后，batch 复用参数，不传 --show-prompts。断点中保留展开的提示词和分组，不要在 resume、retry 时重新导入文件。

```powershell
node scripts/client.mjs plan --mode lines --file "$tablePath" --prompt-column "描述"
node scripts/client.mjs plan --mode lines --file "$templatePath" --variables "$valuesPath" --reference-dir "$imageDir" --reference-mode group --reference-counts 2,3 --show-prompts
```

### 从文件夹按数字逐行配图

用户指定“选文件夹”“按文件名数字顺序配 TXT”“把第几行的图换一下”时，使用以下步骤。只操作用户选定的文件夹。网页选“逐行生成”，导入 TXT，再点“选择文件夹”。导入会替换当前配图，并自动展开清单。点一条提示词旁的文件名可以和另一行交换，点“换图”可以从外部另选。也可调整缩略图顺序或点“按数字重排”。移除多余图片只影响当前清单，不删除磁盘文件。

1. 先运行本机 `plan --mode lines --file "$promptPath" --reference-dir "$imageDir"`。文件夹默认使用 line，也可显式指定 group，不能混用 `--reference`。仅取顶层 PNG、JPG、JPEG、WebP 文件，忽略子目录、点开头的文件和其他类型。顶层最多 5000 张，批量不设文件总字节数上限。按文件名中数字的数值逐段比较，例如图1、图2、图10。等值优先前导零较少的名称，再比较文件名。无数字排在末尾。以实际保留的提示词顺序配对，文件名数字不等于 TXT 物理行号。空行跳过，除非指定去重，否则保留重复行。
2. 用 `reference_mapping` 展示原 TXT 行号、提示词简要内容、文件名及成品范围。逐条核对行号，结合原 TXT 读取提示词。文件名和原图只在本地预览。仅要求预览或调整时不提交。若 `ready` 为 false，说明缺图或多图，检查 `issue`、`folder_files`、`unused_indices`。提示相同编号或无编号，不能自行删减图片或忽略缺图。
3. 按用户要求手动调整时传 `--reference-order 2,1,3` 交换前两张。序号从 1 开始，指 `folder_files` 数字排序后的清单位置。每条保留的提示词填一个不重复序号，图片有多余时可明确选择子集。每条生成多张只指定一次。改动后重新预览。若指定文件夹以外的替换图片，可改用按目标顺序传入多个 `--reference` 的逐行方式。
4. 已明确要求生成且匹配无误时，使用相同的参数和本次预览返回的 `reference_check` 提交，内容变化被拦截时重新预览。不把本地路径、文件名或校验值写进生图提示词。重启、继续或重试时直接使用原批次，不重新扫描目录。

下面示例假定有三条有效提示词，用户指定交换前两张并要求并发 2。自动匹配时去掉 `--reference-order` 和其后的序号。只预览时执行前四行。提交前核对通道、尺寸和数量。

```powershell
$inputs = @('--mode','lines','--file',$promptPath,'--reference-dir',$imageDir,'--reference-order','2,1,3','--concurrency','2','--size','1536x1024')
$plan = node scripts/client.mjs plan @inputs | ConvertFrom-Json
$plan.reference_mapping | Format-Table line,filename,first,last
if (-not $plan.ready) { throw '请核对文件夹和配图数量' }
node scripts/client.mjs batch @inputs --reference-check $plan.reference_check --provider codex --request-id "$requestId"
```

### 大型任务、暂存和修复

- 一次创建一个逻辑任务，用一个请求编号、一个批次编号和一个输出目录。工作台每 50 张分段显示进度。并发超过 50 时可同时派发多个分段的任务。5000 张为单次任务的成品上限，按有效提示词数乘以每条张数计算。不要按段手工再提交。进度中的 `part / parts` 显示分段，`preparing_reference` 表示正在本机处理的成品序号。每段结束后仍沿用并发、间隔、限流等待和断点。
- `plan` 预览大文件夹时只核对文件名、顺序和元数据。若 `deferred_validation` 为真，`ready` 只表示配图数量可用。图片解码、尺寸校验和压缩在实际调度时按需执行。`reference_bytes` 是所选文件总字节数。`check_scope=file_metadata` 使用文件名、顺序、大小和时间戳核对变化，`file_content` 额外核对文件内容。预览后不要编辑源文件。
- 批量参考图没有整批 32 MiB 限制。为了保证关闭页面或重启后还可使用，提交时先逐张流式写入本机加密缓存。请留出容纳原参考图、成品和 ZIP 的磁盘空间。在网页“本机加密暂存”完成并出现进度前保持页面打开。此时可取消暂存，不会请求生图服务。收到批次编号后可关页面。若提交确认中断，先查 `batches`，不要直接另建任务。
- 排到对应项才解密其配图并校验，自动处理过大的图片。已保存、文件异常、结果未知的项均不会自动重发。带 `reference_error` 的项单独标记，跳过这次生图，其他项继续。用 `progress --filter issues` 找到对应成品序号。网页在该项点“换图”。Skill 只在用户指定替换图片后运行下方第一条命令。同一个参考图对应多张时，替换会修复相关的待重试项。换图本身不生图，用户要求补生成时再重试目标项。不要重新发送原批次。

```powershell
node scripts/client.mjs replace --id "$batchId" --index 6 --reference "$replacement"
node scripts/client.mjs retry --id "$batchId" --index 6 --wait
```

## 批量生成与下载

网页入口在“图片生成”顶部。命令行与网页共用一个批次队列，一次只运行一批，可在同一批内并发生成。单条提示词要多个同主题版本可选“同词多图”，多卖点分别出独立图片用“智能套图”，保留提示词内的换行。每行独立出图选“逐行生成”，默认每个非空行一张。设置每行张数可让同一行生成多张。图片按清单顺序编号，与完成先后无关。每个任务 1–5000 张，TXT 为 UTF-8，最多 1 MiB，每条最多 32,000 个字符。用户只要导入或预览时不要提交。用户要求批量生成时先确认已明确的模式、总张数、通道、尺寸和内容，总张数为保留行数乘以每行张数。默认保留重复行，用户要求去重时才启用 --dedupe，按去掉首尾空白后的完整文本精确匹配，保留首次出现的行。不要额外提交测试请求或重复计费。

提交前可离线核对总张数、重复行数、原始行号和编号范围。命令行预览不需要启动服务，输出不含提示词原文。网页可展开“预览生成清单”查看原文。下例预览每行两张并去重，用户仅要求预览时在此结束。

```powershell
node scripts/client.mjs plan --mode lines --file "$promptPath" --copies 2 --dedupe --size 1024x1536
```

下列两个示例按需要任选一个，使用绝对路径和用户指定的参数。将同词多图的 4 换为目标数量，逐行模式不带 --count，按用户要求添加 --copies N、--dedupe，预览与实际提交保持同样选项。默认 PNG，也可用 --format jpeg 或 --format webp。尺寸、质量和透明背景沿用单图规则。官方 Key 通道用 --provider key。

```powershell
node scripts/client.mjs batch --mode repeat --count 4 --file "$promptPath" --provider codex --size 1536x1024 --format png
node scripts/client.mjs batch --mode lines --file "$promptPath" --provider codex --size 1024x1536 --format png
```

### 查看本机运行日志

展开工作台批次下的“运行日志”，或用 `node scripts/client.mjs logs --id "$batchId"` 查看最近 100 条及完整文件位置。每批在 `%LOCALAPPDATA%\Image2Studio\logs\batches\` 下按批次编号追加 JSONL 文件，保留跨重启的并发数、暂停、继续、限流、单张结果和时间。日志不自动清除，升级前未记录的事件无法补录。日志独立于断点，不含提示词、参考图、原始响应和登录凭据，不打入成品 ZIP。若有日志写入告警，检查磁盘和权限，先用 progress 核对进度，避免重复提交。

### 定时生成一次

当用户希望指定时刻开始，先核对日期、时区、张数、通道、尺寸及额度授权。网页在生成按钮上方勾选“定时生成”，按电脑本地时间选择日期和时间。Skill 对 plan 和 batch 使用相同的 --start-at 参数，推荐带时区的 ISO 时间。单张使用 repeat 和 --count 1，逐行、模板、配图、并发和间隔可照常组合。预览不会预约。下面的日期仅作格式示例。

```powershell
node scripts/client.mjs plan --mode repeat --count 1 --file "单条.txt" --start-at "2030-08-01T21:00:00+08:00"
node scripts/client.mjs batch --mode repeat --count 1 --file "单条.txt" --provider codex --start-at "2030-08-01T21:00:00+08:00"
```

记录批次编号，核对 scheduled_at 毫秒时间戳。一次只占用一个活动批次，到点才向服务发送。可关浏览器或将 EXE 收到托盘。需要电脑保持唤醒、本机服务运行且原账号可用。若重启，在指定时间前重新启动工作台并连接原账号，会恢复等待。服务启动时已过期或休眠延迟超过一分钟会暂停，确认后用 resume 开始。pause 保留预约时间，时间前 resume 继续等待，cancel 结束。已发出的批次遵守常规断点规则，不自动重发。

### 设置并发数

同词多图和逐行模式都可在网页直接填写“并发数”，或给 `plan`、`batch` 加 `--concurrency 2`。支持自定义正整数，例如 `--concurrency 8` 或 `--concurrency 16`，默认 1。填写值是并发上限，实际同时派发的数量受待生成张数、间隔和限流状态影响。不要把每段 50 张当作并发上限。不要为实现并发启动多个批次或后台脚本。只按用户指定的数量设置，未指定数值但明确要求并发时可用 2。并发数不会增加总张数。例子中每行生成两张，最多同时请求两张。

```powershell
node scripts/client.mjs plan --mode lines --file "$promptPath" --copies 2 --concurrency 2 --size 1536x1024
$requestId = [guid]::NewGuid().ToString()
node scripts/client.mjs batch --mode lines --file "$promptPath" --copies 2 --concurrency 2 --size 1536x1024 --provider codex --request-id "$requestId"
```

为新批次生成唯一的 `$requestId` 并记录。相同请求编号重复提交时，即使只改了并发数，也会返回原批次。查看进度时关注 concurrency（本批上限）、in_flight（当前在途）、running_indices（在途序号）和 peak_in_flight（历史峰值）。每张图的 started_at、ended_at 以毫秒计，elapsed_ms 是请求处理耗时，批次的 elapsed_ms 累加各图耗时。并发时它可能大于实际等待时间。

暂停后在结果区直接填写“本批并发”再点继续，或运行 `node scripts/client.mjs resume --id "$batchId" --concurrency 1 --wait`。retry 也能指定并发。省略该参数沿用上次设置，旧版本的断点按 1 恢复。临时限流由工作台统一等待和恢复，勿从外部重复提交。鉴权失败、额度不足或结果未知时停止派发，先核对额度和账号状态，再按用户意愿处理。不要切换账号或绕过限制。限流等待和恢复探测期间只可维持或下调并发。第三方网关没有保证的安全并发数，提高并发会增加内存占用和触发限流的风险。高频自动化任务宜用官方图片 API 并遵守该项目的用量与速率限制。

### 设置生图间隔与限流恢复

同词多图与逐行生成均可在网页选择固定间隔或随机间隔。在 Skill 中将间隔换算成秒，给 plan、batch、resume 或 retry 添加 `--interval 5` 或 `--interval-min 3 --interval-max 8`。两种写法互斥。范围为 0–86400 秒，最多三位小数，随机上限须大于下限。新批次固定间隔默认为 0，继续或重试默认沿用上次设置。网页在暂停后可以调整本批间隔和并发再继续。

```powershell
node scripts/client.mjs plan --mode lines --file "$promptPath" --interval 5 --concurrency 2
node scripts/client.mjs batch --mode lines --file "$promptPath" --provider codex --size 1536x1024 --interval-min 3 --interval-max 8 --concurrency 2
node scripts/client.mjs resume --id "$batchId" --interval 10 --concurrency 1
```

示例独立使用。第一张立即派发，整批以相邻两次请求发出时间之差为准，随机模式每次独立取值。在并发已满或临时限流期间，实际间隔可能更长。每次仅派发队列中的一项，无额外探测请求。暂停、关闭网页或重启后保留抽取的间隔与冷却截止时间。

遇到可恢复的 HTTP 429 时，工作台先暂停派发，当前并发减半向下取整，最低 1。同一次并发中多条限流只降低一次，保留最长等待。优先遵守服务端返回的等待时间，至少等 1 秒。没有提示时从 30 秒开始逐次翻倍，单次最多 15 分钟。等在途请求结束且间隔与冷却均到期后，自动重试一张被拒的图片。成功后按已降低的并发继续，仍被限流则再次等待。等待中可以暂停或结束批次。重启服务后仍需对原批次执行 resume，恢复时保留未结束的冷却。

检查 progress 或 watch 的 interval（间隔）、requested_concurrency（设定并发）、concurrency（生效并发）、rate_limit_count（临时限流次数）、cooldown_until 和 next_dispatch_at（毫秒时间戳）。等待期间的 retry_pending 属于 waiting。禁止把已完成、文件异常或结果未知的图片作为限流项重试。仅在明确收到临时限流拒绝时自动恢复，账号、计费或硬性额度错误需要人工核对。

提交后记录返回的 id（批次编号）和 directory（自动保存目录）。每张成品独立保存到本机 %LOCALAPPDATA% 下的 Image2Studio/batches/日期_批次编号，按 001、002 依次命名。同步等待可在提交时加 --wait，或者使用 watch 观察实时进度。等待超时先用 batches 或 progress 查状态，禁止直接重发。相同账号、参数和 --request-id 在保留的批次内跨重启去重。继续时始终使用 resume，无需重新创建批次。

```powershell
node scripts/client.mjs batches
node scripts/client.mjs progress --id "$batchId"
node scripts/client.mjs watch --id "$batchId"
node scripts/client.mjs pause --id "$batchId"
node scripts/client.mjs resume --id "$batchId"
node scripts/client.mjs retry --id "$batchId" --index 2
node scripts/client.mjs retry --id "$batchId"
node scripts/client.mjs cancel --id "$batchId"
node scripts/client.mjs zip --id "$batchId" --out "$zipPath"
```

按意图选择单条命令。progress 可用 --filter pending、saved、issues 筛选未完成、已保存或异常项，头部统计始终针对整批。line 是源文件行号，copy 是该行第几张，index 是整批的唯一序号。旧批次没有行号时按原始编号处理。

当用户明确要从队列移除一张，先暂停并等到 paused，确认该项仍为 waiting 后执行 `node scripts/client.mjs omit --id "$batchId" --index 3`，将 3 换为整批序号。其他图片编号保持不变。连续三张失败后若还有等待项会自动暂停，先检查 pause_reason 和失败原因，不自动重试或续跑。

暂停或结束后，在途图片会先完成保存。paused 时用 resume 继续。cancel 跳过未开始项。失败项按原序号保留，批次结束后可单独重试或不带 --index 重试全部失败项。重试会再次消耗额度，只在用户要求时执行。遇到限额或账号异常，先检查失败原因。网页可刷新或关闭，后台会继续运行。要停下后再关机，先 pause 并等到 paused 或完成，避免产生结果不确定的请求。

## 断点续跑

1. 工作台关闭或电脑重启后，重新启动服务并连接原账号。ChatGPT 使用原授权，官方 API Key 由用户在网页重新输入相同的密钥。加密断点绑定本机 Windows 用户与账号，存放在 `%LOCALAPPDATA%\Image2Studio\checkpoints`。成品单独保存在 batches 目录，批次 ZIP 包含成品图片及可选的鞋类套图配文。请勿迁移或分享登录文件和断点。
2. 运行 `node scripts/client.mjs batches`。查看批次编号、成功数、排队或临时限流待重试的 waiting、待核对的 uncertain、文件异常的 missing。查状态时只报告，不提交。出现 queue_error 时停止批量提交，保留本机记录，检查存储和登录。列表默认保留最近 20 批，保留仍需核对的任务。
3. 用户要求继续时，对指定批次执行 `node scripts/client.mjs resume --id "$batchId" --wait`。只有一个暂停批次时可用 `node scripts/client.mjs resume --wait`。网页可点“继续剩余 N 张”。重新打开服务仅恢复进度，不自动消耗额度。继续只会处理排队中及因临时限流待重试的序号，不重复派发已保存项，也不要求原 TXT。找不到原批次时检查账号与保存路径，不从头重新提交。
4. review 或 uncertain 表示有项目需核对。请求发出后中断时，上游可能已经完成。先查看任务和用量，普通 resume 和 retry 都不会重发这些项目。处理完队列后，用户明确要跳过时执行 `node scripts/client.mjs skip --id "$batchId" --index 2`。只有用户明确同意再次提交该序号并承担可能的重复费用时，才可执行 `node scripts/client.mjs resubmit --id "$batchId" --index 2 --confirm-charge`。不要将一般续跑请求解释为同意重发。
5. 文件异常时说明应把原图片放回原位置再重新启动工作台。已生成的缺失、损坏或被替换的文件不会被当成未开始项。

检查最终状态、成功数和失败数，逐一核对 items 中的 actual_size 及实际文件尺寸。用 zip 下载当前批次已保存的成品到新的 ZIP 路径，向用户提供链接并说明未完成项。不要把提示词、网关配置或密钥放入下载包。若用户只要求控制队列或查看进度，报告对应结果即可。

## 找回与下载

提交后中断时，先运行 `node scripts/client.mjs jobs`，按任务编号、时间、模型和状态查找对应记录。用实际任务编号与对应格式的输出路径下载。

```powershell
node scripts/client.mjs download --id "$jobId" --out "$outputPath"
node scripts/client.mjs download --id "$jobId" --out "$originalPath" --original
```

第一条取回选定尺寸的成品，第二条取回上游原图。按用户需要选择。任务字段 `source_size`、`actual_size`、`resized` 分别表示上游尺寸、成品尺寸与是否调整。请求编号用于去重，任务编号用于下载。仅在原任务仍保留时，相同 `--request-id` 和参数可复用原任务。找不到任务时避免盲目重发。

单图和批次的近期预览合计最多 8 个、1 小时或 96 MiB，断开账号或停止服务后清空。停止前先保存需要的图片。本地 API 说明位于工作台的“API 调用”页面。如需接入其他程序，用户可在本机自行复制调用密钥。服务重启后密钥会更新。
