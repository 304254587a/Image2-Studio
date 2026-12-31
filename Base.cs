using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
[assembly:AssemblyTitle("Image 2 Studio")]
[assembly:AssemblyDescription("Image 2 Studio 生图工作台 · Windows x64")]
[assembly:AssemblyProduct("Image 2 Studio")]
[assembly:AssemblyVersion("3.8.0.0")]
[assembly:AssemblyFileVersion("3.8.0.0")]

internal static partial class App {
    const string Title="Image 2 Studio 3.8.0";
    static readonly string Local=Environment.GetCommandLineArgs().Length==2 &&
        Environment.GetCommandLineArgs()[1]=="--self-test"
        ? Path.Combine(Path.GetTempPath(),"i2check-"+Guid.NewGuid().ToString("N"))
        : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string Root=Path.Combine(Local,"Image2Studio");
    static readonly string Logs=Path.Combine(Root,"logs");
    static readonly Assembly This=Assembly.GetExecutingAssembly();
    static readonly string StartupLog=Path.Combine(Logs,"desktop-380-"+DateTime.Now.ToString("yyyyMMdd")+".log");
    static bool test;
    static void Log(string message){
        try {File.AppendAllText(StartupLog,DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff")+" ["+Process.GetCurrentProcess().Id+"] "+message+Environment.NewLine,new UTF8Encoding(false));}
        catch (IOException){} catch(UnauthorizedAccessException){}
    }
    static void Tell(string text) {
        if(!test)MessageBox.Show(text,Title,MessageBoxButtons.OK,MessageBoxIcon.Information);
    }
    static string Hash(Stream f){
        using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(f)).Replace("-","").ToLowerInvariant();
    }
    static void SafeFolder(string folder){
        Directory.CreateDirectory(folder);
        if((File.GetAttributes(folder)&FileAttributes.ReparsePoint)!=0)
            throw new InvalidDataException("Unexpected linked folder");
    }
    static string Member(string root,string name){
        string basePath=Path.GetFullPath(root)+Path.DirectorySeparatorChar;
        if(name.Contains(":")||name.Contains("\\")||name.StartsWith("/")||name.Contains(".."))
            throw new InvalidDataException();
        var path=Path.GetFullPath(Path.Combine(root,name.Replace('/','\\')));
        if(!path.StartsWith(basePath,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException();
        return path;
    }
    static bool Valid(string folder, Dictionary<string,string[]> files){
        if(!Directory.Exists(folder))return false;
        SafeFolder(folder);
        var dirs=new Stack<string>();
        dirs.Push(folder);
        int count=0;
        while(dirs.Count>0){
            var dir=dirs.Pop();
            foreach(string sub in Directory.GetDirectories(dir)){SafeFolder(sub);dirs.Push(sub);}
            foreach(string file in Directory.GetFiles(dir)){
                string name=file.Substring(folder.Length+1).Replace('\\','/');
                string[] parts;
                var info=new FileInfo(file);
                if(!files.TryGetValue(name,out parts)||info.Length!=long.Parse(parts[1])||
                    (info.Attributes&FileAttributes.ReparsePoint)!=0)return false;
                using(var s=File.OpenRead(file))if(Hash(s)!=parts[0])return false;
                count++;
            }
        }
        return count==files.Count;
    }
    static string Prepare(Action<int,string> stageInfo){
        stageInfo(6,"检查本机安装目录");
        string apps=Path.Combine(Root,"app");
        SafeFolder(apps);
        string id;
        using(var s=This.GetManifestResourceStream("manifest"))id=Hash(s).Substring(0,12);
        var files=new Dictionary<string,string[]>(StringComparer.OrdinalIgnoreCase);
        using(var r=new StreamReader(This.GetManifestResourceStream("manifest"))){
            string line;
            while((line=r.ReadLine())!=null){var parts=line.Split('|');files.Add(parts[2],parts);}
        }
        string path=Path.Combine(apps,"3.8.0-"+id);
        if(Directory.Exists(path)) stageInfo(30,"正在校验已安装文件");
        if(Valid(path,files)){Log("CACHE_VERIFIED");return path;}
        if(Directory.Exists(path)){
            // Never replace a local file if the contents no longer match the release.
            int n=0;
            string repair;
            do{
                repair=path+"-repair-"+(++n);
                if(Valid(repair,files)){Log("CACHE_VERIFIED");return repair;}
            }while(Directory.Exists(repair));
            path=repair;
        }
        stageInfo(32,"正在安装工作台和本机网关");
        var stage=Path.Combine(apps,"staging-"+Guid.NewGuid().ToString("N"));
        SafeFolder(stage);
        using(var s=This.GetManifestResourceStream("package"))
        using(var z=new ZipArchive(s,ZipArchiveMode.Read)){
            if(z.Entries.Count!=files.Count)throw new InvalidDataException();
            long total=0,done=0; int previous=32;
            foreach(var e in z.Entries) total+=e.Length;
            foreach(var entry in z.Entries){
                var name=entry.FullName;
                if(!files.ContainsKey(name)||entry.Length!=long.Parse(files[name][1]))throw new InvalidDataException();
                string dest=Member(stage,name);
                SafeFolder(Path.GetDirectoryName(dest));
                using(var input=entry.Open())
                using(var output=new FileStream(dest,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                {
                    byte[] buffer=new byte[81920]; int bytes;
                    while((bytes=input.Read(buffer,0,buffer.Length))!=0){
                        output.Write(buffer,0,bytes);done+=bytes;
                        int value=32+(int)(44*done/total);
                        if(value>previous){
                            previous=value;
                            stageInfo(value,"正在安装工作台和本机网关");
                        }
                    }
                }
            }
        }
        stageInfo(80,"正在校验安装文件");
        if(!Valid(stage,files))throw new InvalidDataException();
        Directory.Move(stage,path);
        Log("EXTRACTED_VERIFIED");
        return path;
    }
    static void Folder(string name){
        try {
            string dir=Path.Combine(Root,name);
            SafeFolder(dir);
            Process.Start(new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe"),"\""+dir+"\""){UseShellExecute=false});
        }catch{Tell("无法打开文件夹，请在文件资源管理器中打开 "+Root);}
    }
    static void Send(Process child,string command){
        try{
            if(!child.HasExited){child.StandardInput.WriteLine(command);child.StandardInput.Flush();}
        }catch(IOException){}catch(InvalidOperationException){}
    }

    static ProcessStartInfo LaunchInfo(string folder){
        var info=new ProcessStartInfo(Path.Combine(folder,"node.exe"),"desktop.mjs"+(test?" --self-test":"")){
            WorkingDirectory=folder,UseShellExecute=false,CreateNoWindow=true,
            RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true
        };
        info.EnvironmentVariables["LOCALAPPDATA"]=Local;
        info.EnvironmentVariables.Remove("NODE_OPTIONS");
        info.EnvironmentVariables.Remove("NODE_PATH");
        return info;
    }
    static string Install(Action<int,string> report){
        SafeFolder(Root);SafeFolder(Logs);
        Log(test?"CHECK_START":"START");
        using(var mutex=new Mutex(false,@"Local\Image2Studio_Setup_380")){
            bool held=false;
            try{
                try{held=mutex.WaitOne(45000);}catch(AbandonedMutexException){held=true;}
                if(!held)throw new TimeoutException();
                return Prepare(report);
            }finally{if(held)mutex.ReleaseMutex();}
        }
    }
    static int Check(){
        try{
            var dir=Install((i,s)=>{});
            using(var p=Process.Start(LaunchInfo(dir))){
                p.ErrorDataReceived+=(s,e)=>{};
                p.BeginErrorReadLine();
                bool ok=false;
                string line;
                while((line=p.StandardOutput.ReadLine())!=null){
                    if(line=="TEST_OK")ok=true;
                    if(line.EndsWith("_OK")||line=="CHECK_FAILED")Log(line);
                }
                p.WaitForExit(); return ok && p.ExitCode==0 ? 0:1;
            }
        }catch(Exception e){Log("TEST_FAILED "+e.GetType().Name);return e is PathTooLongException ? 12 : 11;}
        finally{
            // Check only runs under --self-test, in the process-specific temporary directory.
            try{
                var folder=new DirectoryInfo(Local);
                if(test && folder.Exists && folder.Name.StartsWith("i2check-") &&
                    folder.Parent.FullName.Equals(new DirectoryInfo(Path.GetTempPath()).FullName.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase) &&
                    (folder.Attributes & FileAttributes.ReparsePoint)==0){
                    // Windows can briefly hold the gateway executable after its process exits.
                    for(int attempt=0;attempt<30;attempt++){
                        folder.Refresh();
                        if(!folder.Exists || (folder.Attributes & FileAttributes.ReparsePoint)!=0)break;
                        try{folder.Delete(true);break;}
                        catch(IOException){}catch(UnauthorizedAccessException){}
                        Thread.Sleep(150);
                    }
                }
            }catch(IOException){}catch(UnauthorizedAccessException){}
        }
    }
}
