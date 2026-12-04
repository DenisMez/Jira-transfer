# Rasterise the utility's own vector icon for Chrome's PNG icon slots.
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
$extensionRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$iconDirectory = Join-Path $extensionRoot 'assets/icons'
New-Item -ItemType Directory -Path $iconDirectory -Force | Out-Null
[xml]$logo = Get-Content -LiteralPath (Join-Path $extensionRoot 'assets/task-transfer-icon.svg') -Raw
$mark = @($logo.svg.path)
foreach ($iconSize in @(16, 32, 48, 128, 256)) {
    $visual = [System.Windows.Media.DrawingVisual]::new()
    $drawing = $visual.RenderOpen()
    $scale = $iconSize / 64.0
    $transform = [System.Windows.Media.MatrixTransform]::new($scale, 0, 0, $scale, 0, 0)
    $drawing.PushTransform($transform)
    foreach ($shape in $mark) {
        $color = [System.Windows.Media.ColorConverter]::ConvertFromString($shape.fill)
        $brush = [System.Windows.Media.SolidColorBrush]::new($color)
        $drawing.DrawGeometry($brush, $null, [System.Windows.Media.Geometry]::Parse($shape.d))
    }
    $drawing.Pop()
    $drawing.Close()
    $bitmap = [System.Windows.Media.Imaging.RenderTargetBitmap]::new($iconSize, $iconSize, 96, 96, [System.Windows.Media.PixelFormats]::Pbgra32)
    $bitmap.Render($visual)
    $encoder = [System.Windows.Media.Imaging.PngBitmapEncoder]::new()
    $encoder.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
    $stream = [System.IO.File]::Create((Join-Path $iconDirectory "icon-$iconSize.png"))
    try { $encoder.Save($stream) } finally { $stream.Dispose() }
}
