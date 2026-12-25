@echo off

cd /d "%~dp0"

if not exist ".git\hooks" mkdir ".git\hooks"

copy /Y "git-hooks\post-checkout" ".git\hooks\post-checkout" >nul

echo 已安装 Git 自动下载钩子：.git\hooks\post-checkout

echo.

echo 之后每次 git checkout 会自动补齐缺失的 ONNX 模型权重（约 12 GB）。

echo 临时关闭：set SLM_AUTO_PULL_MODELS=0

echo 调整分组：set SLM_AUTO_MODELS_GROUP=onnx,safetensors

echo 全量下载：运行 pull-models.bat


