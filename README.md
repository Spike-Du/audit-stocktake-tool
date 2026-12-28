# 审计盘点工具

安卓现场盘点工具，支持导入 Excel / CSV，固定资产、存货、在建工程盘点，照片水印，以及按公司导出表格、照片和备份。

资产卡片的序号来自导入表格的“序号”列，可在搜索框输入序号快速查找。旧数据可重新导入同一张表，选择保留已有记录以补充序号。

## 安装

安装根目录中的 审计盘点工具-v25.4.apk，适用于 Android 10（API 29）及以上。通过“其他应用打开”将附件发送到现场盘点助手，或在应用中选择本地文件。

## 本地构建

需要 Windows PowerShell、JDK 17、Android SDK Platform 35 和 Build Tools 35.0.0。执行：

    powershell -ExecutionPolicy Bypass -File .\android\build.ps1 -Jdk <JDK路径> -Sdk <SDK路径>

首次构建会在项目根目录生成本地签名文件。请妥善保管以便后续升级。不同签名生成的 APK 需要作为新安装版本处理。

源代码包含 SheetJS 社区版，许可见 android/SheetJS-LICENSE.txt。地图地址解析需要配置相应服务的 Key 并联网。

## 使用许可

本项目采用[审计盘点工具源码公开许可](LICENSE)。允许免费使用、修改和免费分发，也允许在收费审计业务中免费使用。未经另行许可，不得出售或收费分发本项目的修改版本。

由于限制了修改版本的收费销售，本项目属于源码公开软件，不符合开放源代码促进会（OSI）的开源定义。

SheetJS Community Edition 按其 Apache License 2.0 单独授权，见 [SheetJS 许可证](android/SheetJS-LICENSE.txt)。利安达名称和 Logo 的使用需取得相应权利人的许可。
