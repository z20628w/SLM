# 在当前用户的 PowerShell 中交互配置。
$ErrorActionPreference = 'Stop'
$secret = Read-Host '输入 BabelArk API 密钥（隐藏输入，留空沿用现有密钥）' -AsSecureString
if ($secret.Length) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        [Environment]::SetEnvironmentVariable('BABELARK_API_KEY',
            [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr), 'User')
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    }
}
Write-Host '已保存。请在 WorkBuddy 中打开 E:\SLM 并新建对话。'
