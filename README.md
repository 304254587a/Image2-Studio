# Image 2 Studio 3.8.0 独立桌面工程

这是 Windows x64 版的完整应用工程，可在新目录中直接构建。源代码、前端、图像处理依赖、Node.js 和本机网关均包含在本目录内。构建过程无需在本机安装 Codex Skill 或下载旧版发布包。

## 运行与构建

- 运行已编译的 Image2-Studio-3.8.0-Windows-x64.exe，在浏览器「图片生成 → 智能套图 → AI 卖点主图」中使用。工作台地址为 http://127.0.0.1:4183/ 。旧版占用端口时，先确认生成进度，暂停并等待在途图片保存后再退出旧版。请勿让不同版本同时处理同一批次。
- 本机编译需要 Windows x64、Python 3.11 或更高版本和 .NET Framework 4.x 的 64 位 C# 编译器。双击 Build.cmd 或在此目录运行 `python -B build.py`。默认输出到 dist。已有同名文件时可执行 `python -B build.py dist-next` 另选目录，避免覆盖原版。
- 想直接验证源码，可在本目录执行 `.\node.exe desktop.mjs --self-test`。编译时也会运行新 EXE 的 --self-test。检查范围包括本机解包、文件完整性、图像处理、网页资源、通用主题与首图依赖、分组逐图、三种鞋类分组、每套五个视角、首图依赖、配文条件和本机网关。不会登录或发送真实生图请求。
- 调试界面可在本目录运行 `.\node.exe desktop.mjs`，保留终端。工作台使用原来的本机数据目录。关闭服务前先完成或暂停进行中的任务。

## 源码导航

| 路径 | 内容 |
| --- | --- |
| Base.cs | 桌面程序版本、解包校验和服务进程 |
| Controls.cs | Windows 控制台、托盘和套图进度 |
| desktop.mjs | 工作台启动、端口复用、状态报告和自检 |
| image2-studio/scripts/studio.mjs | 本地 HTTP 服务和网页资源 |
| image2-studio/scripts/responses.mjs | 对话请求、流式解析、去重与原图校验 |
| image2-studio/scripts/web/separate-ui.js、separate.mjs、smart.mjs | 分组编辑、逐张主题、共同参考、成品编号和校验 |
| image2-studio/scripts/web/index.html、style.css、shoe-ui.js | 鞋类套图面板、文件选择和清单预览 |
| image2-studio/scripts/web/shoes.mjs | 分组、尺寸、套数、六种场景及文案模板 |
| image2-studio/scripts/shoes.mjs | 裁白边、上脚照拍摄要求、首图引用及配文输出 |
| image2-studio/scripts/batches.mjs、sources.mjs、jobs.mjs、zip.mjs | 队列、参考图、成品尺寸与压缩包 |
| image2-studio/scripts/client.mjs、batch-client.mjs | 命令行预览与提交 |
| files.txt、build.py、Build.cmd | 资源清单、打包校验、编译和自检 |

新加运行文件时，将相对路径按每行一个补到 files.txt。网页模块需同时在 studio.mjs 中登记。打包只读取清单和明确列出的依赖。账号、密钥、成品、断点和日志保存在用户的运行目录中，均不随源码分发。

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

默认每张一款。同款多角度可合用最多七张白底图，保留一个参考位置给首张成功图。每套依次拍摄斜前方、侧面、俯拍、后跟、转身。每款分别选择竖版和方图套数，成品为 1440 × 1920 和 1600 × 1600，按上游结果在本地等比放大并按需居中裁切。开启配文后，集齐一套五张会附带一条本地模板文案，保存 TXT 并加入 ZIP。

图像生成需要用户在工作台连接所选通道，实际生成可能计费。画面一致性与真实鞋型还原程度受模型影响。第三方运行时和网关以编译好的依赖形式提供，相关许可参见 NODE-LICENSE.txt、image2-studio/scripts/gateway/LICENSE 和依赖目录。
