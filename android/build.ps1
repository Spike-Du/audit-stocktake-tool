param(
    [string]$Jdk = 'F:\3.所有agent工具\Zulu-JDK_安卓编译环境\jdk-17',
    [string]$Sdk = 'F:\3.所有agent工具\Android-SDK_安卓开发工具'
)
$ErrorActionPreference = 'Stop'
$env:JAVA_HOME = $Jdk
$env:PATH = "$Jdk\bin;$env:PATH"
$tools = Join-Path $Sdk 'build-tools\35.0.0'
$platform = Join-Path $Sdk 'platforms\android-35\android.jar'
$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $root '交付'
$keydir = Join-Path $root '.signing'
$work = Join-Path ([IO.Path]::GetTempPath()) ('stocktake-build-' + [guid]::NewGuid())
$key = Join-Path $keydir 'field-stocktake.p12'
$secret = Join-Path $keydir 'password.dpapi'
function Run([string]$tool,[string[]]$arguments) {
    & $tool @arguments
    if ($LASTEXITCODE -ne 0) { throw "构建步骤失败 $tool ($LASTEXITCODE)" }
}
New-Item -Type Directory -Force -Path $work,"$work\classes",$out,$keydir | Out-Null
try {
    if (!(Test-Path $secret)) {
        if (Test-Path $key) { throw '现有签名缺少密码文件' }
        $password = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
        ConvertTo-SecureString $password -AsPlainText -Force | ConvertFrom-SecureString | Set-Content $secret
    }
    $secure = Get-Content $secret | ConvertTo-SecureString
    $env:STOCKTAKE_SIGN_PASS = [Net.NetworkCredential]::new('', $secure).Password
    if (!(Test-Path $key)) {
        Run "$Jdk\bin\keytool.exe" @('-genkeypair','-alias','field','-keystore',$key,'-storetype','PKCS12','-storepass:env','STOCKTAKE_SIGN_PASS','-keypass:env','STOCKTAKE_SIGN_PASS','-keyalg','RSA','-keysize','3072','-validity','10000','-dname','CN=Field Stocktake Local Android')
    }
    Copy-Item -LiteralPath "$PSScriptRoot\res","$PSScriptRoot\assets","$PSScriptRoot\AndroidManifest.xml",$platform -Destination $work -Recurse
    Run "$tools\aapt2.exe" @('compile','--dir',"$work\res",'-o',"$work\res.zip")
    Run "$tools\aapt2.exe" @('link','-I',"$work\android.jar",'--manifest',"$work\AndroidManifest.xml",'-A',"$work\assets",'-o',"$work\unsigned.apk","$work\res.zip")
    $sources = (Get-ChildItem "$PSScriptRoot\src" -Filter '*.java' -Recurse).FullName
    Run "$Jdk\bin\javac.exe" (@('-encoding','UTF-8','-source','8','-target','8','-classpath',$platform,'-d',"$work\classes") + $sources)
    Run "$Jdk\bin\jar.exe" @('cf',"$work\classes.jar",'-C',"$work\classes",'.')
    Run "$Jdk\bin\java.exe" @('-cp',"$tools\lib\d8.jar",'com.android.tools.r8.D8','--min-api','29','--lib',$platform,'--output',$work,"$work\classes.jar")
    Push-Location $work
    try { Run "$tools\aapt.exe" @('add','unsigned.apk','classes.dex') } finally { Pop-Location }
    Run "$tools\zipalign.exe" @('-f','4',"$work\unsigned.apk","$work\aligned.apk")
    $apk = Join-Path $out '现场盘点助手-v25.6.apk'
    $signer = "$tools\lib\apksigner.jar"
    Run "$Jdk\bin\java.exe" @('-jar',$signer,'sign','--ks',$key,'--ks-key-alias','field','--ks-pass','env:STOCKTAKE_SIGN_PASS','--v4-signing-enabled','false','--out',"$work\signed.apk","$work\aligned.apk")
    Run "$Jdk\bin\java.exe" @('-jar',$signer,'verify','--verbose',"$work\signed.apk")
    Copy-Item "$work\signed.apk" $apk -Force
    Get-FileHash -Algorithm SHA256 $apk
} finally {
    Remove-Item Env:STOCKTAKE_SIGN_PASS -ErrorAction SilentlyContinue
    $resolved = [IO.Path]::GetFullPath($work)
    if ($resolved.StartsWith([IO.Path]::GetFullPath([IO.Path]::GetTempPath()), [StringComparison]::OrdinalIgnoreCase) -and (Split-Path $resolved -Leaf) -match '^stocktake-build-[a-f0-9-]{36}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}


