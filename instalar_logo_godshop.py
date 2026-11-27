from PIL import Image
from pathlib import Path
import shutil
import time

root = Path.cwd()
res = root / "android" / "app" / "src" / "main" / "res"
logo_path = root / "assets" / "logo" / "godshop-icon.png"

if not logo_path.exists():
    raise FileNotFoundError(f"Logo não encontrada: {logo_path}")

logo = Image.open(logo_path).convert("RGBA")

backup = root / "backup_icons_godshop_" / time.strftime("%Y%m%d_%H%M%S")
backup.mkdir(parents=True, exist_ok=True)

densities = {
    "mipmap-mdpi": 1,
    "mipmap-hdpi": 1.5,
    "mipmap-xhdpi": 2,
    "mipmap-xxhdpi": 3,
    "mipmap-xxxhdpi": 4,
}

generated = []

for folder, scale in densities.items():
    directory = res / folder
    directory.mkdir(parents=True, exist_ok=True)

    # Ícones tradicionais: 48dp
    size = int(48 * scale)
    icon = logo.resize((size, size), Image.Resampling.LANCZOS)

    # Foreground adaptativo: canvas de 108dp,
    # logo contida na área segura de 72dp
    fg_size = int(108 * scale)
    safe_size = int(72 * scale)

    foreground = Image.new("RGBA", (fg_size, fg_size), (0, 0, 0, 0))
    resized_logo = logo.resize((safe_size, safe_size), Image.Resampling.LANCZOS)

    offset = (fg_size - safe_size) // 2
    foreground.alpha_composite(resized_logo, (offset, offset))

    files = {
        "ic_launcher.png": icon,
        "ic_launcher_round.png": icon,
        "ic_launcher_foreground.png": foreground,
    }

    for name, image in files.items():
        target = directory / name
        temp = directory / (name + ".tmp.png")

        image.save(temp, format="PNG")

        # Validar PNG e dimensões
        with Image.open(temp) as check:
            check.verify()

        with Image.open(temp) as check:
            if check.size != image.size:
                raise RuntimeError(f"Dimensões inválidas: {temp}")

        generated.append((temp, target))

# Backup dos ícones antigos antes de qualquer substituição
for _, target in generated:
    if target.exists():
        backup_file = backup / target.parent.name / target.name
        backup_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(target, backup_file)

# Substituir somente depois de todos os PNGs gerados e validados
for temp, target in generated:
    temp.replace(target)

# Validação final
for folder in densities:
    directory = res / folder

    for name in (
        "ic_launcher.png",
        "ic_launcher_round.png",
        "ic_launcher_foreground.png",
    ):
        file = directory / name

        if not file.exists() or file.stat().st_size == 0:
            raise RuntimeError(f"Arquivo ausente ou vazio: {file}")

        with Image.open(file) as im:
            im.verify()

print()
print("LOGO GODSHOP INSTALADA COM SUCESSO!")
print("Backup dos ícones anteriores:", backup)
print()

for folder, scale in densities.items():
    print(f"{folder}:")
    print(f"  Launcher: {48 * scale:.0f} x {48 * scale:.0f}")
    print(f"  Foreground: {108 * scale:.0f} x {108 * scale}")
    print()

print("Todos os 15 PNGs foram gerados e validados.")
