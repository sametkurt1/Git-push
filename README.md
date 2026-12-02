# 🚀 GitHub Push Manager (Windows & Linux Single-Binary)

Windows ve Linux için geliştirilmiş; çift tıkla çalışabilen, ultra hafif, hızlı ve güvenli **tek binary (`gpm.exe` / `gpm-linux`)** Git & GitHub yönetim aracı.

Terminalde tekrar tekrar `git add .`, `git commit -m "..."`, `git push` komutlarıyla uğraşmak yerine; ister interaktif **Terminal Arayüzü (TUI)** ile, ister tek satırlık **CLI komutlarıyla** tüm projelerinizi anında yönetin.

---

## ✨ Temel Özellikler

- **🖱️ Windows ve Linux Çift Tık Desteği:**
  - **Linux:** Proje klasöründeki `GitHub-Push-Manager.desktop` kısayoluna veya doğrudan `bin/gpm-linux` ikilisine çift tıkladığınızda, TTY olmadığını (`isatty`) algılayıp sisteminizdeki terminal öykünücüsünü (`konsole`, `alacritty`, `kitty`, `gnome-terminal`, `ptyxis`, `kgx`, `xfce4-terminal`, `wezterm`, `foot`, `ghostty`, `tilix`, `xterm` vb.) otomatik açar.
  - **Windows:** Proje klasöründeki `GitHub-Push-Manager.bat` başlatıcısına veya doğrudan `bin/gpm.exe` dosyasına çift tıklayarak çalıştırabilirsiniz. `GitHub-Push-Manager.bat`, `bin/gpm.exe` henüz derlenmemişse Go ile otomatik derler, UTF-8 konsol modunu açar ve başlangıç hatasında konsol penceresini hemen kapatmadan beklemede tutar.
- **⚡ Platforma Özel Yerel Optimizasyonlar:**
  - **Windows:** GitHub API istekleri doğrudan yerel **WinHTTP (`winhttp.dll`)** üzerinden çalışır (Schannel TLS 1.3, sistem sertifika deposu, otomatik sistem proxy ve küçük `.exe` boyutu). Git komutları `CREATE_NO_WINDOW` ve `core.fscache=true` ile çalışır.
  - **Linux:** Standart Go `net/http` istemcisi, `Setpgid` süreç grubu temizliği (zaman aşımında yetim süreç bırakmaz) ve `SSH_ASKPASS_REQUIRE=never` ile arka planda takılma olmadan çalışır.
- **🔗 Mevcut GitHub Deposuna Bağlama & Akıllı Pull/Push:**
  - Yerel `.git` klasörü olmayan veya remote bağlantısı kopmuş klasörleri **`o`** tuşuyla GitHub'daki mevcut deponuza **yerel tek bir dosyayı bile ezmeden** bağlayın (`[MATCH]` ile eşleşen depo en üstte listelenir; `u` ile özel URL girilebilir).
  - Commit'lenmemiş yerel değişiklikler varken **`l` (Pull)** yaptığınızda etkileşimli seçim sunulur:
    - **`[1]` Stash + Pull (`--autostash`)**: Yerel düzenlemelerinizi koruyarak uzak güncellemeleri çeker.
    - **`[2]` GitHub Son Sürümüne Eşitle (Yedekli)**: Yerel farkları önce `git stash` içine yedekleyip klasörü GitHub'daki son sürüme eşitler.
- **📁 Eşzamanlı Klasör Tarama & Yüksek Hassasiyetli Git Ayrıştırması:**
  - `git status --porcelain=v2 -z` ile Türkçe karakterli (`Şeyler/günlük şey.txt`) ve boşluklu yolları hatasız okur.
- **🛡️ Hassas Dosya (.env) Güvenlik Kalkanı & `.gitignore` Üretici:**
  - `.env`, `.env.*`, `credentials.json`, `secrets.json`, `*.pem`, `id_rsa` gibi gerçek sır dosyalarını algılar (kaynak kod dosyalarında yanlış alarm üretmez); **`g`** ile `.gitignore`'a ekler.
- **🔒 Güvenli Kimlik Yönetimi:**
  - Token'lar `.git/config` dosyasına yazılmaz ve komut satırı argümanlarına (`argv` / `ps`) geçilmez.
  - Yalnızca `github.com` HTTPS adreslerine kapsamlandırılmış `GIT_CONFIG_COUNT` ortam değişkenleri kullanılır; TUI token girişi `•` ile maskelenir.
- **💾 Akıllı Yapılandırma & Taşınabilir (Portable) Mod:**
  - Varsayılan olarak OS ayar dizinini kullanır (`~/.config/github-push-manager` veya `%AppData%\github-push-manager`, `0700`/`0600` izinlerle).
  - İkilinin yanında `./data` klasörü veya `.portable` dosyası varsa ya da `GPM_PORTABLE=1` ayarlıysa taşınabilir USB moduna geçer.

---

## 🛠️ Teknoloji Yığını

- **Dil:** Go 1.22+ (`CGO_ENABLED=0`, `amd64` + `arm64`)
- **Arayüz (TUI):** [Charmbracelet Bubble Tea](https://github.com/charmbracelet/bubbletea) + dahili hafif VT100 stil/kutu motoru
- **GitHub API:** Windows'ta yerel WinHTTP (`winhttp.dll`), Linux'ta `net/http`
- **Git Entegrasyonu:** `os/exec` (CGO bağımsız, `GIT_CONFIG_COUNT` güvenli yetkilendirme)

---

## 🖱️ Windows ve Linux'ta Çift Tık ile Çalıştırma

### Windows
- Proje klasöründeki **`GitHub-Push-Manager.bat`** dosyasına (veya derlenmiş **`bin\gpm.exe`** dosyasına) doğrudan çift tıklayın.
- `bin\gpm.exe` henüz mevcut değilse `GitHub-Push-Manager.bat` (Go kuruluysa) otomatik olarak derleyip başlatır. Bir proje klasörünü `GitHub-Push-Manager.bat` üzerine sürükleyip bırakarak o klasörle de açabilirsiniz.

### Linux
1. **Proje Klasöründen Doğrudan Çift Tık:**
   - **`GitHub-Push-Manager.desktop`** veya doğrudan **`bin/gpm-linux`** dosyasına çift tıklayın.
2. **Masaüstü ve Uygulama Menüsüne Simgeli Kurulum (Önerilen):**
   ```bash
   ./scripts/install-linux.sh
   # veya: make install-linux
   ```
   `~/.local/bin/gpm`, uygulama simgesi, Uygulama Menüsü girdisi ve Masaüstü kısayolunu kurar. Kaldırmak için:
   ```bash
   ./scripts/uninstall-linux.sh
   ```

---

## 🚀 Derleme (Windows & Linux Cross-Platform)

### Gereksinimler
- **Go** (v1.22+ — Arch/CachyOS: `sudo pacman -S go`)
- **Git**

### Linux'ta Derleme (Linux + Windows ikilileri)
```bash
./build.sh                # bin/gpm-linux (amd64) ve bin/gpm.exe (amd64)
./build.sh --test --all   # testler + linux/windows amd64 ve arm64
# veya:
make build
make build-all
```

### Windows'ta Derleme (PowerShell — Windows + Linux ikilileri)
```powershell
powershell -ExecutionPolicy Bypass -File ./build.ps1
powershell -ExecutionPolicy Bypass -File ./build.ps1 -Test -All
```

---

## 💻 Kullanım

### 1. İnteraktif Terminal Arayüzü (TUI)

| Tuş | İşlev |
| :---: | :--- |
| `↑` / `↓`, `k` / `j`, `PgUp` / `PgDn`, `Home` / `End` | Projeler arasında gezinme ve kaydırma |
| `o` | Yerel klasörü GitHub'da zaten var olan bir depoya bağla (yerel dosyalar korunur) |
| `p` | Seçili projeyi stage'e al, commit mesajı sor ve GitHub'a pushla (doğrulanmışsa otomatik bağlar) |
| `l` | Uzak depodan değişiklikleri çek (yerel fark varsa `[1] Stash+Pull` veya `[2] GitHub Sürümüne Eşitle` sorar) |
| `L` (`Shift+L`) | Yerel farkları `git stash` içine yedekleyip klasörü GitHub'daki son sürüme eşitle |
| `m` / `y` | GitHub'da olup yerelde eksik olan depoları seçip paralel klonla |
| `c` | GitHub'da olmayan projeyi GitHub'da oluştur, bağla ve ilk push'u yap |
| `g` | Algılanan `.env` / hassas dosyaları `.gitignore`'a ekle |
| `i` | Git deposu olmayan klasörde `git init` yapıp `main` dalını kur |
| `s` / `r` | Klasörü ve depoları yeniden tara |
| `d` | Taranacak ana klasör yolunu değiştir (`~/Projeler` ve `file://` yolları desteklenir) |
| `t` | GitHub Personal Access Token (PAT) gir veya güncelle (`•` maskeli) |
| `q` / `Ctrl+C` | Çıkış yap |

### 2. Komut Satırı (CLI) Modu
```bash
# Linux
./bin/gpm-linux --scan --dir "~/Belgeler/Projeler"
./bin/gpm-linux --push "~/Belgeler/Projeler/my-app" -m "feat: update"
./bin/gpm-linux --clone-missing --dir "~/Belgeler/Projeler"
./bin/gpm-linux --version
```

```powershell
# Windows
.\bin\gpm.exe --scan --dir "C:\Users\Samet\Documents\Projeler"
.\bin\gpm.exe --push "C:\Users\Samet\Documents\Projeler\my-app" -m "feat: update"
.\bin\gpm.exe --clone-missing --dir "C:\Users\Samet\Documents\Projeler"
.\bin\gpm.exe --version
```

---

## 🧪 Testler
```bash
go test -v -race ./...
# veya:
make test
```
