export function formatRelativeTime(timestamp: number | string): string {
  const time = typeof timestamp === 'string' ? new Date(timestamp).getTime() : timestamp
  if (isNaN(time)) return String(timestamp)

  const diffMs = Date.now() - time
  const diffSec = Math.floor(diffMs / 1000)
  const diffMin = Math.floor(diffSec / 60)
  const diffHour = Math.floor(diffMin / 60)
  const diffDay = Math.floor(diffHour / 24)

  if (diffSec < 60) return 'Az önce'
  if (diffMin < 60) return `${diffMin} dk önce`
  if (diffHour < 24) return `${diffHour} saat önce`
  if (diffDay === 1) return 'Dün'
  if (diffDay < 30) return `${diffDay} gün önce`
  return new Date(time).toLocaleDateString('tr-TR')
}

export function getStatusBadgeInfo(status: string) {
  switch (status) {
    case 'M':
      return { label: 'Değiştirildi', color: 'bg-amber-500/20 text-amber-300 border-amber-500/30' }
    case 'A':
      return { label: 'Eklendi', color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' }
    case 'D':
      return { label: 'Silindi', color: 'bg-rose-500/20 text-rose-300 border-rose-500/30' }
    case 'R':
      return { label: 'Yeniden Adlandırıldı', color: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30' }
    case 'C':
      return { label: 'Kopyalandı', color: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30' }
    case 'U':
      return { label: 'Çakışma (merge)', color: 'bg-orange-500/20 text-orange-300 border-orange-500/30' }
    case '??':
      return { label: 'Yeni (Takip Edilmiyor)', color: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30' }
    default:
      return { label: 'Değişiklik', color: 'bg-slate-500/20 text-slate-300 border-slate-500/30' }
  }
}

/**
 * Çok satırlı metni kısaltır - UI'da uzun hata mesajlarını taşırmak için
 */
export function truncate(text: string, max = 80): string {
  if (!text) return ''
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`
}

export function getTechStackColor(tech: string) {
  switch (tech) {
    case 'Node.js':
      return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
    case 'Python':
      return 'bg-blue-500/10 text-blue-400 border-blue-500/20'
    case '.NET':
      return 'bg-purple-500/10 text-purple-400 border-purple-500/20'
    case 'Rust':
      return 'bg-amber-500/10 text-amber-400 border-amber-500/20'
    case 'Go':
      return 'bg-cyan-500/10 text-cyan-400 border-cyan-500/20'
    case 'Java':
      return 'bg-red-500/10 text-red-400 border-red-500/20'
    case 'PHP':
      return 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20'
    case 'Ruby':
      return 'bg-rose-500/10 text-rose-400 border-rose-500/20'
    case 'Flutter':
      return 'bg-sky-500/10 text-sky-400 border-sky-500/20'
    case 'Dart':
      return 'bg-teal-500/10 text-teal-400 border-teal-500/20'
    case 'Web':
      return 'bg-orange-500/10 text-orange-400 border-orange-500/20'
    default:
      return 'bg-slate-500/10 text-slate-400 border-slate-500/20'
  }
}
