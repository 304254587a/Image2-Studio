using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;
internal static partial class App {
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr window);
    [STAThread]
    static int Main(string[] args){
        test=args.Length==1 && args[0]=="--self-test";
        if(test)return Check();
        try {
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using(var wake=new EventWaitHandle(false,EventResetMode.AutoReset,@"Local\Image2Studio_Show_380"))
            using(var gate=new Mutex(false,@"Local\Image2Studio_Window_380")){
                bool own=false;
                try{own=gate.WaitOne(0);}catch(AbandonedMutexException){own=true;}
                if(!own){wake.Set();return 0;}
                try{
                    using(var window=new Dashboard(wake))Application.Run(window);
                }finally{gate.ReleaseMutex();}
            }
            return 0;
        }catch(Exception ex){
            Log("UI_FAILED "+ex.GetType().Name);
            Tell("控制台启动失败，请检查本机运行环境和日志目录。\n"+Logs);
            return 1;
        }
    }
    internal sealed class Dashboard:Form {
        static Color Hex(string s){return ColorTranslator.FromHtml("#"+s);}
        static readonly Color Navy=Hex("193955"),Ink=Hex("173247"),Muted=Hex("516A79"),Teal=Hex("007967"),Pale=Hex("F1F5F6"),Rust=Hex("AE442D");
        readonly EventWaitHandle wake;
        readonly NotifyIcon tray=new NotifyIcon();
        readonly ContextMenuStrip menu=new ContextMenuStrip();
        readonly System.Windows.Forms.Timer clock=new System.Windows.Forms.Timer();
        readonly ConcurrentQueue<string> events=new ConcurrentQueue<string>();
        readonly Label headline,detail,amount,connection,proxy,work,hint,badge;
        readonly Panel track,fill;
        readonly Button primary,stop,quit;
        readonly ToolStripItem menuOpen,menuExit;
        readonly bool preview;
        Process child;
        bool owns,online,starting,stopping,exiting,closable,manual,failed;
        bool triedTray;
        Color surface=Color.White;
        Label Caption(Control p,string text,int x,int y,int w,int h,float px,Color color,bool bold=false,bool right=false){
            var c=new Label{Text=text,Location=new Point(x,y),Size=new Size(w,h),ForeColor=color,BackColor=Color.Transparent,
                Font=new Font("Microsoft YaHei UI",px*0.75f,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Point),
                TextAlign=right?ContentAlignment.MiddleRight:ContentAlignment.MiddleLeft,UseMnemonic=false};
            p.Controls.Add(c);return c;
        }
        Panel Box(Control p,int x,int y,int w,int h,Color bg){
            var c=new Panel{Location=new Point(x,y),Size=new Size(w,h),BackColor=bg};
            p.Controls.Add(c);return c;
        }
        Button ActionButton(string text,int x,int y,int w,int h,EventHandler click,bool accent=false){
            var b=new Button{Text=text,Location=new Point(x,y),Size=new Size(w,h),Cursor=Cursors.Hand,
                FlatStyle=FlatStyle.Flat,BackColor=accent?Teal:Color.White,ForeColor=accent?Color.White:Navy,
                Font=new Font("Microsoft YaHei UI",10.5f,FontStyle.Bold,GraphicsUnit.Point)};
            b.FlatAppearance.BorderSize=accent?0:1;
            b.FlatAppearance.BorderColor=Hex("C9D7DC");
            b.FlatAppearance.MouseOverBackColor=accent?Hex("006458"):Hex("E2EEEF");
            b.Click+=click;Controls.Add(b);return b;
        }
        internal Dashboard(EventWaitHandle evt,bool design=false){
            wake=evt;preview=design;
            SuspendLayout();
            Text="Image 2 Studio 控制台  ·  3.8.0";
            FormBorderStyle=FormBorderStyle.FixedSingle;
            MaximizeBox=false;
            StartPosition=FormStartPosition.CenterScreen;
            AutoScaleDimensions=new SizeF(96,96);AutoScaleMode=AutoScaleMode.Dpi;
            ClientSize=new Size(600,482);BackColor=Pale;DoubleBuffered=true;
            using(var s=This.GetManifestResourceStream("brand"))Icon=new Icon(s,32,32);
            var header=Box(this,0,0,600,78,Navy);
            var mark=Box(header,23,15,48,48,Navy);
            mark.Paint+=(s,e)=>{
                var g=e.Graphics;
                g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                g.ScaleTransform(mark.Width/36f,mark.Height/36f);
                using(var sun=new SolidBrush(Hex("FFBF80")))g.FillEllipse(sun,20,7,8,8);
                using(var mountains=new SolidBrush(Hex("9DDED1")))
                    g.FillPolygon(mountains,new Point[]{new Point(3,28),new Point(13,12),new Point(20,22),new Point(25,17),new Point(33,28)});
            };
            Caption(header,"Image 2 Studio",82,10,335,35,24,Color.White,true);
            Caption(header,"本机控制台    /    v3.8.0",84,44,320,22,13,Hex("B8D3DF"));
            badge=Caption(header,"启动中",394,22,178,32,15,Hex("A3E9D7"),true,true);
            var state=Box(this,22,96,556,124,surface);
            headline=Caption(state,"正在准备工作台",18,11,442,37,21,Ink,true);
            amount=Caption(state,"0%",463,12,75,37,18,Teal,true,true);
            track=Box(state,19,57,518,6,Hex("E2ECEE"));
            fill=Box(track,0,0,1,6,Teal);
            detail=Caption(state,"首次启动将自动安装，完成后会打开外部浏览器。",18,69,521,47,14,Muted);
            var info=Box(this,22,233,556,119,surface);
            Caption(info,"账号连接",18,8,115,27,14,Muted);
            connection=Caption(info,"等待连接",135,8,402,27,14,Ink,true);
            Caption(info,"网关代理",18,45,115,27,14,Muted);
            proxy=Caption(info,"正在检查",135,45,402,27,14,Ink,true);
            Caption(info,"当前任务",18,82,115,27,14,Muted);
            work=Caption(info,"等待工作台启动",135,82,402,27,14,Ink,true);
            foreach(int y in new[]{39,76})Box(info,19,y,518,1,Pale);
            primary=ActionButton("正在启动",22,370,158,42,(s,e)=>{
                if(online)Send(child,"OPEN");
                else StartStudio();
            },true);
            ActionButton("成品目录",190,370,117,42,(s,e)=>Folder("batches"));
            ActionButton("运行日志",317,370,117,42,(s,e)=>Folder("logs"));
            stop=ActionButton("停止服务",444,370,134,42,(s,e)=>StopStudio(false));
            hint=Caption(this,"关闭窗口会收至托盘，后台继续运行。",22,423,403,43,13,Muted);
            quit=ActionButton("退出程序",444,427,134,32,(s,e)=>StopStudio(true));
            menu.Items.Add("显示控制台",null,(s,e)=>Restore());
            menuOpen=menu.Items.Add("打开工作台",null,(s,e)=>Send(child,"OPEN"));
            menu.Items.Add("运行日志",null,(s,e)=>Folder("logs"));
            menu.Items.Add(new ToolStripSeparator());
            menuExit=menu.Items.Add("退出程序",null,(s,e)=>StopStudio(true));
            tray.Icon=Icon;tray.Text="Image 2 Studio 控制台";tray.ContextMenuStrip=menu;
            tray.DoubleClick+=(s,e)=>Restore();tray.BalloonTipClicked+=(s,e)=>Restore();
            FormClosing+=(s,e)=>{
                if(closable||preview||e.CloseReason!=CloseReason.UserClosing)return;
                if(!starting&&!online&&child==null)return;
                e.Cancel=true;ToTray();
            };
            Resize+=(s,e)=>{if(!preview&&WindowState==FormWindowState.Minimized)ToTray();};
            FormClosed+=(s,e)=>{clock.Stop();clock.Dispose();tray.Visible=false;tray.Dispose();menu.Dispose();};
            clock.Interval=100;clock.Tick+=(s,e)=>Tick();
            primary.Enabled=stop.Enabled=quit.Enabled=menuOpen.Enabled=menuExit.Enabled=false;
            Shown+=(s,e)=>{if(!preview){tray.Visible=true;clock.Start();BeginInvoke((Action)StartStudio);}};
            ResumeLayout(true);
        }
        void ToTray(){
            if(!tray.Visible)return;
            Hide();
            if(!triedTray){
                triedTray=true;tray.ShowBalloonTip(3000,"Image 2 Studio","控制台已收至托盘。双击托盘图标或桌面程序即可还原。",ToolTipIcon.Info);
            }
        }
        void Restore(){
            Show();WindowState=FormWindowState.Normal;
            BringToFront();Activate();SetForegroundWindow(Handle);
        }
        internal void Stage(int value,string title){
            headline.Text=title;
            fill.Width=Math.Max(1,track.Width*value/100);amount.Text=value+"%";
            badge.Text=value<32?"准备中":value<86?"安装中":"连接中";
            if(value>=86)detail.Text="文件校验完成，正在连接本机服务并检查账号状态。";
            else if(value==30)detail.Text="已找到安装文件。校验完成后会自动打开外部浏览器。";
        }
        void StartStudio(){
            if(starting||child!=null)return;
            starting=true;exiting=stopping=online=owns=manual=failed=false;
            Stage(2,"正在准备工作台");
            primary.Text="正在启动";stop.Text="停止服务";quit.Text=menuExit.Text="退出程序";
            primary.Enabled=stop.Enabled=quit.Enabled=menuOpen.Enabled=menuExit.Enabled=false;
            amount.ForeColor=fill.BackColor=Teal;
            connection.Text="等待连接";proxy.Text="正在检查";work.Text="等待工作台启动";
            detail.Text="首次启动将自动安装，完成后会打开外部浏览器。";
            hint.Text="关闭窗口会收至托盘，后台继续运行。";
            ThreadPool.QueueUserWorkItem(o=>{
                try{
                    string dir=Install((i,s)=>events.Enqueue("PROGRESS|"+i+"|"+s));
                    events.Enqueue("PROGRESS|87|正在启动本机服务");
                    var p=new Process{StartInfo=LaunchInfo(dir)};
                    p.OutputDataReceived+=(s,e)=>{if(e.Data!=null)events.Enqueue(e.Data);};
                    p.ErrorDataReceived+=(s,e)=>{if(e.Data!=null)events.Enqueue("STDERR");};
                    if(!p.Start())throw new IOException();
                    child=p;
                    p.BeginOutputReadLine();p.BeginErrorReadLine();
                    p.WaitForExit();
                    events.Enqueue("EXIT");
                }catch(Exception e){Log("LAUNCH_ERROR "+e.GetType().Name);events.Enqueue("FAIL|"+e.GetType().Name);events.Enqueue("EXIT");}
            });
        }
        void End(){
            closable=true;Close();
        }
        void StopStudio(bool exit){
            if(starting||stopping)return;
            if(child==null){End();return;}
            if(!owns&&!exit){ToTray();return;}
            exiting=exit;stopping=true;
            stop.Enabled=quit.Enabled=menuExit.Enabled=false;
            Send(child,owns?"STOP":"CLOSE");
        }
        void ErrorState(string reason){
            failed=true;online=false;menuOpen.Enabled=false;primary.Enabled=false;
            badge.Text="需要处理";headline.Text="工作台未能启动";
            detail.Text=reason;amount.ForeColor=fill.BackColor=Rust;amount.Text="!";
            connection.Text="未连接";proxy.Text="尚未就绪";work.Text="请检查启动信息";stop.Text="停止服务";
            hint.Text="可打开运行日志查看详情，排查后点击“重新启动”。";
            if(!preview)Restore();
        }

        void SetState(string[] v){
            if(v.Length!=7)return;
            connection.Text=v[1]=="codex"?"ChatGPT 已连接":v[1]=="key"?"API Key 已连接":"尚未登录，请在工作台连接账号";
            proxy.Text=v[2]=="system"?"跟随系统代理":v[2]=="direct"?"直接连接":"未启用本机代理";
            string count=v[4]+" / "+v[5]+" 张";
            switch(v[3]){
                case "scheduled":
                    long ms;
                    if(long.TryParse(v[6],out ms)&&ms>0&&ms<253402300800000L){
                        var at=new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddMilliseconds(ms).ToLocalTime();
                        work.Text="已预约  "+at.ToString("yyyy-MM-dd HH:mm:ss")+"  ·  "+v[5]+" 张";
                    }
                    break;
                case "selling":work.Text="AI 卖点主图生成中    "+count;break;
                case "smart":work.Text="智能套图生成中    "+count;break;
                case "combined":work.Text="分组共图生成中    "+count;break;
                case "separate":work.Text="分组逐图生成中    "+count;break;
                case "shoes":work.Text="鞋类套图生成中    "+count;break;
                case "batch":work.Text="批量生成中    "+count;break;
                case "paused":work.Text="已暂停    "+count+"    在工作台继续";break;
                case "error":work.Text="断点读取异常，请查看工作台";break;
                case "single":work.Text="正在生成单张图片";break;
                default:work.Text="空闲，可以开始生成";break;
            }
            if(badge.Text=="连接中断"){badge.Text="服务就绪";headline.Text="工作台已就绪";detail.Text="已恢复本机连接    ·    http://127.0.0.1:4183/";}
            if(!manual)hint.Text=v[3]=="scheduled"?"请保持电脑唤醒。关闭窗口会收至托盘，预约继续。":owns?"关闭窗口会收至托盘，后台继续运行。":"退出控制台会保留已连接的本机服务。";
        }
        internal void Receive(string line){
            if(line.StartsWith("PROGRESS|")){
                var p=line.Split('|');Stage(int.Parse(p[1]),p[2]);return;
            }
            if(line.StartsWith("STATE|")){SetState(line.Split('|'));return;}
            if(!preview && System.Text.RegularExpressions.Regex.IsMatch(line,@"^[A-Z_]{2,28}$"))Log(line);
            switch(line){
                case "CONNECTING": Stage(94,"正在连接工作台和网关");break;
                case "READY":case "REUSED":
                    online=true;starting=false;owns=line=="READY";
                    Stage(100,owns?"工作台已就绪":"已连接运行中的工作台");
                    badge.Text="服务就绪";detail.Text="正在打开外部浏览器    ·    http://127.0.0.1:4183/";
                    primary.Text="打开工作台";stop.Text=owns?"停止服务":"收至托盘";
                    quit.Text=menuExit.Text=owns?"退出程序":"退出控制台";
                    primary.Enabled=menuOpen.Enabled=stop.Enabled=quit.Enabled=menuExit.Enabled=true;
                    break;
                case "MANUAL":
                    manual=true;detail.Text="未能启动浏览器，请手动打开 http://127.0.0.1:4183/";
                    hint.Text="可重试“打开工作台”，或将地址输入外部浏览器。";
                    if(!preview)Restore();break;
                case "BUSY":case "UNCHECKED":
                    exiting=stopping=false;
                    stop.Enabled=quit.Enabled=menuExit.Enabled=true;
                    detail.Text=line=="BUSY"?"有预约或生成中的任务。请先在工作台暂停或结束任务，再停止服务。":"暂时无法确认任务状态，为保护进度，服务仍在运行。";
                    if(!preview)Restore();break;
                case "OFFLINE":
                    badge.Text="连接中断";headline.Text="正在重新检查服务";
                    detail.Text="暂时无法读取工作台状态，请检查本机运行日志。";connection.Text="暂时无法读取";work.Text="请在工作台核对任务";break;
                case "PORT":ErrorState("本机端口 4183 已被其他程序或旧版工作台占用。请先退出旧版，再重新启动。");break;
                case "START_FAILED":ErrorState("请检查网关文件、目录权限和本机服务，随后重试。");break;
                case "STOPPED":online=false;break;
                case "EXIT":
                    if(child!=null){child.Dispose();child=null;}
                    if(exiting){End();return;}
                    if(!failed){
                        if(stopping){
                            badge.Text="已停止";headline.Text="服务和网关已停止";amount.Text="";
                            fill.Width=0;detail.Text="点击重新启动即可恢复工作台，已保存的进度和成品仍在本机。";
                            connection.Text="已断开";proxy.Text="未运行";work.Text="服务已停止";
                            hint.Text="可以安全退出控制台。";
                        }else ErrorState("服务连接已结束。请检查本机运行日志后重新启动。");
                    }
                    online=owns=starting=stopping=false;
                    primary.Text="重新启动";primary.Enabled=quit.Enabled=menuExit.Enabled=true;
                    menuOpen.Enabled=stop.Enabled=false;quit.Text=menuExit.Text="退出程序";
                    break;
                default:
                    if(line.StartsWith("BROWSER_")){
                        manual=false;
                        detail.Text="已打开外部浏览器    ·    http://127.0.0.1:4183/";
                    }else if(line.StartsWith("FAIL|")){
                        ErrorState(line.Contains("InvalidData")?"文件完整性校验失败。请重新获取完整的 EXE，再重试。":
                            line.Contains("Timeout")?"另一个安装进程正在运行，请稍后重试。":"请检查磁盘可用空间和本机目录写入权限，然后重试。");
                    }
                    break;
            }
        }
        void Tick(){
            if(wake.WaitOne(0))Restore();
            string line;
            while(events.TryDequeue(out line)){Receive(line);if(closable)return;}
        }
    }
}

