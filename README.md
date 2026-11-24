# 🚀 GitHub Push Manager (Windows Single-Binary)

Windows için özel olarak optimize edilmiş; hafif, hızlı ve güvenli **tek binary (`gpm.exe`)** Git & GitHub yönetim aracı.

Terminalde tekrar tekrar `git add .`, `git commit -m "..."`, `git push` komutlarıyla uğraşmak yerine; ister interaktif **Terminal Arayüzü (TUI)** ile, ister tek satırlık **CLI komutlarıyla** tüm projelerinizi anında yönetin.

---

## ✨ Temel Özellikler

- **🪟 Windows Yerel Optimizasyon:**
  - GitHub API istekleri Go'nun ağır `net/http` + `crypto/tls` yığını yerine doğrudan **Windows yerel WinHTTP (`winhttp.dll`)** motoru üzerinden çalışır (yerel Schannel TLS 1.3, Windows sertifika deposu, otomatik sistem proxy desteği ve çok daha küçük `.exe` boyutu).
  - `CREATE_NO_WINDOW` bayrağıyla pencere açıp kapatma parlaması olmadan, `core.fscache=true` NTFS önbelleğiyle hızlı Git taraması yapar.
  - `git.exe` sistem `PATH` içinde bulunamazsa standart Windows Git kurulum yollarını (`Program Files\Git\cmd\git.exe` vb.) otomatik bulur.
- **📁 Eşzamanlı Klasör Tarama:** Goroutines ve semaforlar ile onlarca depoyu paralel tarar; GitHub API istekleri ayrı hız sınırı semaforuyla kontrol edilir.
- **⚡ Yüksek Hassasiyetli Git Ayrıştırması:** `git status --porcelain=v2 -z` kullanarak Türkçe karakterli (`Şeyler\günlük şey.txt`) ve boşluklu dosya yollarını hatasız okur.
- **🛡️ Hassas Dosya (.env) Güvenlik Kalkanı:**
  - `.env`, `.env.*`, `credentials.json`, `secrets.json`, `*.pem`, `id_rsa` gibi riskli dosyalar için kırmızı alarm verir (kaynak kod dosyalarında yanlış alarm üretmez).
  - Tek tuşla (`g`) bu dosyaları `.gitignore` içine güvenle ekler.
- **📄 Otomatik Teknoloji Tespiti & .gitignore Üretici:**
  - Node.js, Python, .NET, Go, Rust, Java, PHP, Ruby, Flutter, Dart ve Web projelerini tanır; mevcut `.gitignore` dosyasını ezmeden yalnızca eksik kuralları ekler.
- **🔄 Akıllı Senkronizasyon & Auto-Rebase Fallback:**
  - Push işlemi `non-fast-forward` nedeniyle reddedilirse güvenli `pull --rebase` çalıştırır; çakışma durumunda işlemi geri alıp çakışan dosyaları raporlar.
- **📥 İki Yönlü Senkronizasyon (Clone Missing):**
  - GitHub hesabınızda olup yerelde eksik olan depoları listeler, seçtiklerinizi eşzamanlı klonlar.
- **🔒 Güvenli Kimlik Yönetimi:**
  - Token'lar `.git/config` dosyasına yazılmaz ve komut satırı argümanlarına (`argv`) geçilmez.
  - Yalnızca `github.com` HTTPS adreslerine kapsamlandırılmış geçici ortam değişkenleri (`GIT_CONFIG_COUNT` + `http.https://github.com/.extraHeader`) kullanılır.
  - TUI token girişi maskelenir (`•`) ve log/hata çıktılarındaki token kalıntıları otomatik temizlenir.
- **💾 Taşınabilir (Portable) Mod:**
  - `gpm.exe` yanındaki `.\data` klasörünü otomatik kullanır; salt-okunur konumda `%APPDATA%\github-push-manager` dizinine düşer.

---

## 🛠️ Teknoloji Yığını

- **Dil:** Go 1.22+ (Windows x64, `CGO_ENABLED=0`)
- **Arayüz (TUI):** [Charmbracelet Bubble Tea](https://github.com/charmbracelet/bubbletea) + dahili hafif Windows VT100 stil/kutu motoru
- **GitHub API:** Windows Native WinHTTP (`winhttp.dll`)
- **Git Entegrasyonu:** `os/exec` + Git for Windows (`core.fscache=true`, `CREATE_NO_WINDOW`)

---

## 🚀 Derleme

### Gereksinimler
- **Windows 10 / 11 (x64)**
- **Go** (v1.22 veya üzeri)
- **Git for Windows**

### PowerShell ile Derleme
```powershell
powershell -ExecutionPolicy Bypass -File ./build.ps1
```

Veya doğrudan `go build` ile:
```powershell
$env:CGO_ENABLED="0"; $env:GOOS="windows"; $env:GOARCH="amd64"
go build -trimpath -ldflags="-s -w -buildid=" -o bin/gpm.exe ./cmd/gpm
```

Derlenen tek dosya `bin\gpm.exe` konumunda oluşur (harici DLL gerektirmez).

---

## 💻 Kullanım

### 1. İnteraktif Terminal Arayüzü (TUI)
```powershell
.\bin\gpm.exe
```

| Tuş | İşlev |
| :---: | :--- |
| `↑` / `↓`, `k` / `j`, `PgUp` / `PgDn`, `Home` / `End` | Projeler arasında gezinme ve kaydırma |
| `p` | Seçili projeyi stage'e al, commit mesajı sor ve GitHub'a pushla |
| `l` | Uzak depodan son değişiklikleri çek (`git pull --rebase`) |
| `m` / `y` | GitHub'da olup yerelde eksik olan depoları seçip klonla |
| `c` | Seçili projeyi GitHub'da oluştur, bağla ve ilk push'u yap |
| `g` | Algılanan `.env` / hassas dosyaları `.gitignore`'a ekle |
| `i` | Git deposu olmayan klasörde `git init` yapıp `main` dalını kur |
| `s` / `r` | Klasörü ve depoları yeniden tara |
| `d` | Taranacak ana klasör yolunu değiştir |
| `t` | GitHub Personal Access Token (PAT) gir veya güncelle |
| `q` / `Ctrl+C` | Çıkış yap |

### 2. Komut Satırı (CLI) Modu
```powershell
# Bir dizindeki tüm projelerin Git ve güvenlik durumunu listele
.\bin\gpm.exe --scan --dir "C:\Users\Samet\Documents\Projeler"

# Belirli bir projeyi tek komutla add + commit + push yap
.\bin\gpm.exe --push "C:\Users\Samet\Documents\Projeler\my-app" -m "feat: new release"

# GitHub hesabında olup hedef klasörde eksik olan tüm depoları klonla
.\bin\gpm.exe --clone-missing --dir "C:\Users\Samet\Documents\Projeler"

# Versiyon bilgisi
.\bin\gpm.exe --version
```

---

## 🧪 Testler
```powershell
go test -v -race ./...
```
