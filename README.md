# 🚀 GitHub Push Manager (Go Single-Binary)

Windows ve Linux için geliştirilmiş; hızlı, hafif, modern ve güvenli **tek binary (single-binary)** Git & GitHub yönetim aracı.

Terminalde tekrar tekrar `git add .`, `git commit -m "..."`, `git push` komutlarıyla uğraşmak yerine; ister interaktif **Terminal Arayüzü (TUI)** ile, ister tek satırlık **CLI komutlarıyla** tüm projelerinizi anında yönetin.

---

## ✨ Temel Özellikler

- **📁 Akıllı ve Eşzamanlı Klasör Tarama:** Goroutines ve semaphore (`sync.WaitGroup`) ile alt dizinlerdeki onlarca depoyu saniyeler içinde paralel tarar.
- **⚡ Yüksek Hassasiyetli Git Ayrıştırması:** `git status --porcelain=v2 -z` kullanarak Türkçe karakterli (`Şeyler/günlük şey.txt`) ve boşluklu dosya yollarını hatasız okur.
- **🛡️ Hassas Dosya (.env) Güvenlik Kalkanı:**
  - Projede `.env`, `.env.*`, `credentials.json`, `secrets.json`, `*.pem`, `id_rsa` gibi riskli dosyalar varsa kırmızı alarm verir.
  - Tek tuşla (`g`) bu dosyaları `.gitignore` içine güvenle ekler.
- **📄 Otomatik Teknoloji Tespiti & .gitignore Üretici:**
  - Node.js, Python, .NET, Go, Rust, Java, PHP, Ruby, Flutter, Dart ve Web projelerini otomatik tanır.
  - Mevcut `.gitignore` dosyasını ezmeden yalnızca eksik güvenlik kurallarını ekler.
- **🔄 Akıllı Senkronizasyon & Auto-Rebase Fallback:**
  - Push işlemi uzak depoda yeni commit'ler olduğu için reddedilirse (`non-fast-forward`), otomatik olarak güvenli `pull --rebase --autostash` çalıştırır ve push'u başarıyla tamamlar.
- **🔒 Güvenli Kimlik Yönetimi:**
  - Token'lar `.git/config` dosyasına yazılmaz veya `ps` / görev yöneticisinde görünecek şekilde argüman olarak geçilmez.
  - `-c http.extraHeader=AUTHORIZATION: basic ...` ile geçici bellek içi yetkilendirme kullanılır.
  - Hata çıktılarındaki token kalıntıları regex temizleyicisi (`SanitizeOutput`) ile otomatik maskelenir.
- **🌐 GitHub API Entegrasyonu:**
  - Uzak deponun GitHub hesabınızda olup olmadığını sorgular.
  - **Ağ hatası veya API rate-limit durumunda depoya asla "yok" demez**, "unverified" (doğrulanamadı) olarak raporlar.
- **💻 Platformlar Arası Taşınabilirlik (Cross-Platform):**
  - `path/filepath` ve `os.UserConfigDir()` ile hem Windows hem Linux uyumlu.
  - USB bellek veya taşınabilir kullanımda uygulamanın yanındaki `./data` klasörünü otomatik tanır.

---

## 🛠️ Teknoloji Yığını

- **Dil:** Go 1.22+ (Idiomatic, Type-Safe, High-Concurrency)
- **Arayüz (TUI):** [Charmbracelet Bubble Tea](https://github.com/charmbracelet/bubbletea) & [Lip Gloss](https://github.com/charmbracelet/lipgloss)
- **Git Entegrasyonu:** Go Standart Kütüphanesi (`os/exec` - CGO bağımsız)
- **GitHub API:** Go Standart Kütüphanesi (`net/http`)
- **Derleme:** 100% Bağımsız Tek Binary (`CGO_ENABLED=0`)

---

## 🚀 Derleme ve Kurulum

### Gereksinimler
- **Go** (v1.22 veya üzeri)
- **Git** (Sistem PATH üzerinde olmalıdır)

### 1. Windows için Derleme (.exe)

Sağlanan PowerShell betiği ile:
```powershell
./build.ps1
```

Veya doğrudan `go build` ile:
```powershell
$env:CGO_ENABLED="0"; $env:GOOS="windows"; $env:GOARCH="amd64"
go build -ldflags="-s -w" -o bin/gpm.exe ./cmd/gpm
```

### 2. Linux / macOS için Derleme

```bash
make build
# veya
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o bin/gpm-linux ./cmd/gpm
```

Derlenen binary `bin/` klasörüne çıkacaktır (~15-20 MB tek bir dosya, harici DLL/kütüphane gerektirmez).

---

## 💻 Kullanım

### 1. İnteraktif Terminal Arayüzü (TUI) Modu

Hiçbir parametre vermeden çalıştırıldığında görsel TUI ekranı açılır:
```powershell
./bin/gpm.exe
```

| Tuş | İşlev |
| :---: | :--- |
| `↑` / `↓` veya `k` / `j` | Projeler arasında yukarı/aşağı gezinme |
| `p` | Seçili projeyi stage'e al, commit mesajı sor ve GitHub'a pushla |
| `l` | Uzak depodan son değişiklikleri çek (`git pull --rebase`) |
| `g` | Algılanan `.env` / hassas dosyaları `.gitignore`'a ekleyip korumaya al |
| `i` | Git deposu olmayan klasörde `git init` yapıp `main` dalını kur |
| `s` / `r` | Klasörü ve depoları yeniden tara |
| `d` | Taranacak ana klasör yolunu değiştir |
| `t` | GitHub Personal Access Token (PAT) gir veya güncelle |
| `q` / `Ctrl+C` | Çıkış yap |

---

### 2. Komut Satırı (Headless / CLI) Modu

Script'lerinizde ve terminal iş akışlarınızda arayüzsüz kullanabilirsiniz:

```powershell
# Bir dizindeki tüm projelerin Git ve güvenlik durumunu listele
./bin/gpm.exe --scan --dir "C:\Users\Samet\Desktop\Projects"

# Belirli bir projeyi tek komutla add + commit + push yap
./bin/gpm.exe --push "C:\Users\Samet\Desktop\Projects\my-app" -m "feat: new release"

# Versiyon bilgisi
./bin/gpm.exe --version
```

---

## 🧪 Testleri Çalıştırma

Go birim testlerini (Git çıktısı temizleyici, hassas dosya dedektörü, URL ayrıştırıcı, ayar motoru) çalıştırmak için:

```bash
go test -v ./pkg/...
```
