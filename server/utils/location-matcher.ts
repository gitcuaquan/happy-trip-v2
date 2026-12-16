import { normalizeVietnamese } from './address-normalizer'
import {
  getPartnerCities,
  getPartnerDistricts,
  type PartnerCity
} from './partner-api'

export interface CatalogWardEntry {
  cityId: string
  cityName: string
  cityNorm: string
  cityClean: string
  wardName: string
  wardNorm: string
  wardClean: string
}

export interface LocationCatalogData {
  cities: PartnerCity[]
  districtsByCityId: Map<string, string[]>
  allEntries: CatalogWardEntry[]
  fetchedAt: number
}

export interface LocationSuggestion {
  city: string
  ward?: string
}

export interface ResolveLocationInput {
  role?: 'pickup' | 'dropoff'
  cityQuery?: string
  wardQuery?: string
  detail?: string
}

export interface ResolveLocationResult {
  matched: boolean
  needsClarification: boolean
  role: 'pickup' | 'dropoff'
  resolvedCity: string | null
  resolvedWard: string | null
  resolvedDetail: string | null
  suggestions: LocationSuggestion[]
  message: string
}

const CACHE_TTL_MS = 10 * 60 * 1000 // 10 phút
let cachedCatalog: LocationCatalogData | null = null
let catalogLoadPromise: Promise<LocationCatalogData> | null = null

export function clearLocationCatalogCache() {
  cachedCatalog = null
  catalogLoadPromise = null
}

export interface ListCitiesResult {
  cities: string[]
  total: number
}

export interface ListWardsResult {
  matched: boolean
  city?: string
  wards: string[]
  total: number
  suggestions?: string[]
  message?: string
}

/**
 * Lấy danh sách tên Tỉnh/Thành phố chuẩn từ catalog (dùng cache).
 */
export async function getSupportedCityNames(): Promise<string[]> {
  const catalog = await getCachedLocationCatalog()
  return catalog.cities.map(c => c.name.trim()).filter(Boolean)
}

/**
 * Liệt kê danh sách Tỉnh/Thành phố (khi không truyền city)
 * hoặc danh sách Phường/Xã thuộc một Tỉnh/Thành phố (khi truyền city), có hỗ trợ lọc theo query.
 */
export async function listLocationsFromCatalog(options?: {
  city?: string
  query?: string
}): Promise<ListCitiesResult | ListWardsResult> {
  const catalog = await getCachedLocationCatalog()
  const cityInput = (options?.city || '').trim()
  const queryInput = (options?.query || '').trim()
  const queryNorm = normalizeVietnamese(queryInput)

  if (!cityInput) {
    const allCities = catalog.cities.map(c => c.name.trim()).filter(Boolean)
    const filtered = queryNorm
      ? allCities.filter(name => normalizeVietnamese(name).includes(queryNorm))
      : allCities

    return {
      cities: filtered,
      total: filtered.length
    }
  }

  const cityMatch = matchCityFromCatalog(cityInput, catalog.cities)
  if (!cityMatch.city) {
    return {
      matched: false,
      wards: [],
      total: 0,
      suggestions: cityMatch.citySuggestions.map(c => c.name),
      message: `Không tìm thấy tỉnh/thành "${cityInput}" trong danh mục Happy Trip.`
    }
  }

  const allWards = catalog.districtsByCityId.get(cityMatch.city.id) || []
  const filteredWards = queryNorm
    ? allWards.filter((ward) => {
        const wNorm = normalizeVietnamese(ward)
        return wNorm.includes(queryNorm) || stripWardPrefix(wNorm).includes(stripWardPrefix(queryNorm))
      })
    : allWards

  return {
    matched: true,
    city: cityMatch.city.name,
    wards: filteredWards,
    total: filteredWards.length
  }
}

function stripCityPrefix(norm: string): string {
  return norm.replace(/^(?:tp\.?|thanh pho|tinh)\s+/i, '').trim()
}

function stripWardPrefix(norm: string): string {
  return norm.replace(/^(?:phuong|xa|thi tran|dac khu|p\.?|x\.?|tt\.?)\s+/i, '').trim()
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function containsWholeTerm(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false
  if (haystack === needle) return true
  const re = new RegExp(`(?:^|\\s|-|,)${escapeRegExp(needle)}(?:$|\\s|-|,)`)
  return re.test(haystack)
}

function extractTrailingNumberToken(norm: string): string | null {
  const m = norm.match(/(?:^|\s)(\d+[a-z]?)$/i)
  return m?.[1] || null
}

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  if (a.length < 2 || b.length < 2) return 0

  const bigramsA = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2)
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1)
  }

  let matches = 0
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2)
    const count = bigramsA.get(bg) || 0
    if (count > 0) {
      matches++
      bigramsA.set(bg, count - 1)
    }
  }

  return (2 * matches) / (a.length - 1 + (b.length - 1))
}

/**
 * Alias tỉnh/thành phố và địa danh vùng sau sáp nhập (2025) sang tên city chuẩn của catalog.
 */
const CITY_ALIAS_GROUPS: Array<{ targetCity: string, keywords: string[] }> = [
  {
    targetCity: 'TP Hồ Chí Minh',
    keywords: [
      'tp ho chi minh', 'ho chi minh', 'tphcm', 'tp hcm', 'hcm', 'sai gon', 'sg',
      'san bay tan son nhat', 'tan son nhat', 'tsn',
      'thu duc', 'binh thanh', 'go vap', 'tan binh', 'phu nhuan', 'tan phu', 'binh tan',
      'quan 2', 'quan 4', 'quan 5', 'quan 6', 'quan 7', 'quan 8', 'quan 10', 'quan 11', 'quan 12',
      'nha be', 'hoc mon', 'cu chi', 'binh chanh', 'can gio',
      'binh duong', 'thu dau mot', 'di an', 'thuan an', 'ben cat', 'tan uyen', 'bau bang', 'dau tieng', 'phu giao',
      'ba ria vung tau', 'ba ria - vung tau', 'brvt', 'br-vt', 'vung tau', 'vungtau', 'ba ria',
      'phu my', 'long hai', 'phuoc hai', 'ho tram', 'xuyen moc', 'dat do', 'long dien', 'chau duc', 'con dao'
    ]
  },
  {
    targetCity: 'Tỉnh Lâm Đồng',
    keywords: [
      'lam dong', 'da lat', 'dalat', 'bao loc', 'duc trong', 'di linh', 'don duong', 'lam ha', 'lac duong',
      'binh thuan', 'phan thiet', 'mui ne', 'la gi', 'ham thuan', 'tuy phong', 'bac binh', 'ke ga', 'mui ke ga',
      'dak nong', 'gia nghia', 'dak mil', 'cu jut', 'krong no'
    ]
  },
  {
    targetCity: 'TP Cần Thơ',
    keywords: [
      'can tho', 'ninh kieu', 'cai rang', 'binh thuy', 'o mon', 'thot not', 'phong dien', 'thoi lai',
      'soc trang', 'vinh chau', 'nga nam', 'my xuyen', 'ke sach',
      'hau giang', 'vi thanh', 'nga bay', 'long my', 'chau thanh a'
    ]
  },
  {
    targetCity: 'Tỉnh Vĩnh Long',
    keywords: [
      'vinh long', 'binh minh', 'long ho', 'mang thit',
      'ben tre', 'ba tri', 'binh dai', 'mo cay', 'giong trom', 'cho lach',
      'tra vinh', 'duyen hai', 'cang long', 'cau ke', 'tieu can'
    ]
  },
  {
    targetCity: 'Tỉnh Tây Ninh',
    keywords: [
      'tay ninh', 'trang bang', 'hoa thanh', 'go dau', 'ben cau', 'duong minh chau', 'nui ba den',
      'long an', 'tan an', 'kien tuong', 'ben luc', 'duc hoa', 'can giuoc', 'can duoc', 'thu thua', 'chau thanh'
    ]
  },
  {
    targetCity: 'Tỉnh Đồng Nai',
    keywords: [
      'dong nai', 'bien hoa', 'long khanh', 'long thanh', 'nhon trach', 'trang bom', 'vinh cuu', 'thong nhat', 'cam my', 'xuan loc', 'dinh quan', 'tan phu',
      'binh phuoc', 'dong xoai', 'binh long', 'phuoc long', 'chon thanh', 'loc ninh', 'bu dang', 'bu dop'
    ]
  },
  {
    targetCity: 'Tỉnh Khánh Hòa',
    keywords: [
      'khanh hoa', 'nha trang', 'cam ranh', 'ninh hoa', 'van ninh', 'dien khanh', 'cam lam', 'khanh vinh', 'truong sa',
      'ninh thuan', 'phan rang', 'thap cham', 'ninh hai', 'ninh phuoc', 'thuan bac', 'thuan nam'
    ]
  },
  {
    targetCity: 'Tỉnh Gia Lai',
    keywords: [
      'gia lai', 'pleiku', 'an khe', 'ayun pa', 'chu se', 'chu prong', 'mang yang', 'kbang',
      'binh dinh', 'quy nhon', 'an nhon', 'hoai nhon', 'tuy phuoc', 'phu cat', 'phu my binh dinh', 'tay son'
    ]
  },
  {
    targetCity: 'Tỉnh Đồng Tháp',
    keywords: [
      'dong thap', 'cao lanh', 'sa dec', 'hong ngu', 'lap vo', 'lai vung', 'thap muoi',
      'tien giang', 'my tho', 'go cong', 'cai lay', 'cai be', 'cho gao'
    ]
  },
  {
    targetCity: 'Tỉnh Đắk Lắk',
    keywords: [
      'dak lak', 'dac lac', 'buon ma thuot', 'bmt', 'buon ho', 'ea kar', 'krong pac', 'cu mgar',
      'phu yen', 'tuy hoa', 'song cau', 'dong hoa', 'tay hoa', 'tuy an'
    ]
  },
  {
    targetCity: 'Tỉnh Cà Mau',
    keywords: [
      'ca mau', 'nam can', 'ngoc hien', 'dam doi', 'thoi binh', 'tran van thoi', 'cai nuoc',
      'bac lieu', 'gia rai', 'hoa binh bac lieu', 'phuoc long bac lieu', 'vinh loi'
    ]
  },
  {
    targetCity: 'Tỉnh An Giang',
    keywords: [
      'an giang', 'long xuyen', 'chau doc', 'tan chau', 'tinh bien', 'tri ton', 'thoai son',
      'kien giang', 'rach gia', 'phu quoc', 'ha tien', 'kien luong', 'hon dat', 'u minh thuong'
    ]
  }
]

/**
 * Alias các quận/khu vực cũ (đặc biệt TP.HCM, Đà Lạt, Vũng Tàu) sang các phường mới sau sáp nhập.
 */
interface OldAreaAliasRule {
  patterns: string[]
  city: string
  wards: string[]
  autoResolveSingle?: boolean
  note?: string
}

const OLD_AREA_ALIASES: OldAreaAliasRule[] = [
  {
    patterns: ['quan 3', 'q3', 'q 3', 'quan ba'],
    city: 'TP Hồ Chí Minh',
    wards: ['Phường Bàn Cờ', 'Phường Xuân Hòa', 'Phường Nhiêu Lộc'],
    note: 'Quận 3 cũ thuộc TP Hồ Chí Minh nay gồm các phường: Phường Bàn Cờ, Phường Xuân Hòa, Phường Nhiêu Lộc.'
  },
  {
    patterns: ['quan 1', 'q1', 'q 1', 'quan mot'],
    city: 'TP Hồ Chí Minh',
    wards: ['Phường Bến Thành', 'Phường Sài Gòn', 'Phường Tân Định', 'Phường Cầu Ông Lãnh'],
    note: 'Quận 1 cũ thuộc TP Hồ Chí Minh nay gồm các phường: Phường Bến Thành, Phường Sài Gòn, Phường Tân Định, Phường Cầu Ông Lãnh.'
  },
  {
    patterns: ['vung tau', 'tp vung tau', 'thanh pho vung tau', 'ba ria vung tau', 'brvt', 'br vt'],
    city: 'TP Hồ Chí Minh',
    wards: ['Phường Vũng Tàu', 'Phường Tam Thắng', 'Phường Rạch Dừa', 'Phường Phước Thắng'],
    autoResolveSingle: true,
    note: 'Vũng Tàu thuộc TP Hồ Chí Minh, điểm trung tâm mặc định là Phường Vũng Tàu.'
  },
  {
    patterns: ['san bay tan son nhat', 'tan son nhat', 'tsn'],
    city: 'TP Hồ Chí Minh',
    wards: ['Sân Bay Tân Sơn Nhất'],
    autoResolveSingle: true,
    note: 'Sân bay Tân Sơn Nhất thuộc TP Hồ Chí Minh.'
  }
]

const OLD_WARD_ALIASES: Array<{ keywords: string[], city: string, wards: string[] }> = [
  { keywords: ['san bay tan son nhat', 'tan son nhat', 'tsn'], city: 'TP Hồ Chí Minh', wards: ['Sân Bay Tân Sơn Nhất'] },
  { keywords: ['vo thi sau', 'p vo thi sau'], city: 'TP Hồ Chí Minh', wards: ['Phường Xuân Hòa'] },
  { keywords: ['da kao', 'dakao', 'ben nghe'], city: 'TP Hồ Chí Minh', wards: ['Phường Sài Gòn', 'Phường Tân Định'] },
  { keywords: ['pham ngu lao', 'nguyen thai binh', 'co giang', 'cau kho', 'nguyen cu trinh'], city: 'TP Hồ Chí Minh', wards: ['Phường Bến Thành', 'Phường Cầu Ông Lãnh'] },
  { keywords: ['thang tam', 'thang nhi'], city: 'TP Hồ Chí Minh', wards: ['Phường Vũng Tàu', 'Phường Tam Thắng'] },
  { keywords: ['thang nhat', 'nguyen an ninh'], city: 'TP Hồ Chí Minh', wards: ['Phường Rạch Dừa', 'Phường Tam Thắng'] },
  { keywords: ['chi linh'], city: 'TP Hồ Chí Minh', wards: ['Phường Phước Thắng', 'Phường Rạch Dừa'] }
]

/**
 * Tải và cache danh mục Tỉnh/Thành + Phường/Xã thật từ Partner API.
 */
export async function getCachedLocationCatalog(forceRefresh = false): Promise<LocationCatalogData> {
  const now = Date.now()
  if (!forceRefresh && cachedCatalog && now - cachedCatalog.fetchedAt < CACHE_TTL_MS) {
    return cachedCatalog
  }

  if (!forceRefresh && catalogLoadPromise) {
    return await catalogLoadPromise
  }

  catalogLoadPromise = (async (): Promise<LocationCatalogData> => {
    const cities = await getPartnerCities()
    if (!cities || cities.length === 0) {
      throw new Error('Không lấy được danh mục tỉnh/thành phố từ hệ thống đối tác Happy Trip.')
    }

    const districtsByCityId = new Map<string, string[]>()
    const allEntries: CatalogWardEntry[] = []

    await Promise.all(
      cities.map(async (city) => {
        const districts = await getPartnerDistricts(city.id).catch(() => [])
        const activeNames = districts
          .filter(d => d && d.name && d.status !== false)
          .map(d => d.name.trim())

        districtsByCityId.set(city.id, activeNames)

        const cityNorm = normalizeVietnamese(city.name)
        const cityClean = stripCityPrefix(cityNorm)

        for (const wardName of activeNames) {
          const wardNorm = normalizeVietnamese(wardName)
          allEntries.push({
            cityId: city.id,
            cityName: city.name,
            cityNorm,
            cityClean,
            wardName,
            wardNorm,
            wardClean: stripWardPrefix(wardNorm)
          })
        }
      })
    )

    if (allEntries.length === 0) {
      throw new Error('Không tải được danh sách phường/xã hợp lệ từ hệ thống đối tác Happy Trip.')
    }

    const data: LocationCatalogData = {
      cities,
      districtsByCityId,
      allEntries,
      fetchedAt: Date.now()
    }
    cachedCatalog = data
    return data
  })()

  try {
    return await catalogLoadPromise
  } finally {
    catalogLoadPromise = null
  }
}

interface MatchedCityResult {
  city: PartnerCity | null
  oldAreaRule: OldAreaAliasRule | null
  subRegionKeyword: string | null
  citySuggestions: PartnerCity[]
}

function matchCityFromCatalog(rawCityQuery: string, cities: PartnerCity[]): MatchedCityResult {
  const norm = normalizeVietnamese(rawCityQuery)
  if (!norm) {
    return { city: null, oldAreaRule: null, subRegionKeyword: null, citySuggestions: [] }
  }
  const clean = stripCityPrefix(norm)

  // 1. Kiểm tra alias quận/khu vực cũ (Quận 3, Quận 1, Vũng Tàu...)
  for (const rule of OLD_AREA_ALIASES) {
    if (rule.patterns.some(p => containsWholeTerm(norm, p) || containsWholeTerm(clean, p))) {
      const targetCity = cities.find(c => normalizeVietnamese(c.name) === normalizeVietnamese(rule.city)) || null
      if (targetCity) {
        return {
          city: targetCity,
          oldAreaRule: rule,
          subRegionKeyword: null,
          citySuggestions: [targetCity]
        }
      }
    }
  }

  // 2. Khớp trực tiếp với tên city trong catalog
  for (const city of cities) {
    const cNorm = normalizeVietnamese(city.name)
    const cClean = stripCityPrefix(cNorm)
    if (norm === cNorm || clean === cClean) {
      return { city, oldAreaRule: null, subRegionKeyword: null, citySuggestions: [city] }
    }
  }

  // 3. Khớp qua alias các tỉnh/thành phố gộp
  for (const group of CITY_ALIAS_GROUPS) {
    for (const kw of group.keywords) {
      if (containsWholeTerm(norm, kw) || containsWholeTerm(clean, kw)) {
        const targetCity = cities.find(c => normalizeVietnamese(c.name) === normalizeVietnamese(group.targetCity)) || null
        if (targetCity) {
          const isSameAsCityName = stripCityPrefix(normalizeVietnamese(targetCity.name)) === kw
          return {
            city: targetCity,
            oldAreaRule: null,
            subRegionKeyword: isSameAsCityName ? null : kw,
            citySuggestions: [targetCity]
          }
        }
      }
    }
  }

  // 4. Fuzzy match theo độ tương đồng Dice
  const scored = cities
    .map((city) => {
      const cClean = stripCityPrefix(normalizeVietnamese(city.name))
      const score = Math.max(
        diceSimilarity(clean, cClean),
        diceSimilarity(norm, normalizeVietnamese(city.name))
      )
      return { city, score }
    })
    .filter(item => item.score >= 0.55)
    .sort((a, b) => b.score - a.score)

  const top = scored[0]
  const second = scored[1]
  if (top && (!second || top.score - second.score >= 0.15) && top.score >= 0.7) {
    return { city: top.city, oldAreaRule: null, subRegionKeyword: null, citySuggestions: [top.city] }
  }

  return {
    city: null,
    oldAreaRule: null,
    subRegionKeyword: null,
    citySuggestions: scored.slice(0, 4).map(s => s.city)
  }
}

interface ScoredWard {
  entry: CatalogWardEntry
  score: number
  exact: boolean
}

function scoreWardMatches(rawWardQuery: string, pool: CatalogWardEntry[]): ScoredWard[] {
  const norm = normalizeVietnamese(rawWardQuery)
  if (!norm) return []

  const clean = stripWardPrefix(norm)
  const queryNum = extractTrailingNumberToken(norm)

  // Chống "Phường 10" match nhầm "Phường 1"
  const isPureNumberWardQuery = /^(?:phuong|p\.?)?\s*\d+[a-z]?$/i.test(norm)

  const results: ScoredWard[] = []

  for (const entry of pool) {
    // Nếu query là phường đánh số thuần (vd "Phường 10" hoặc "10"), chỉ khớp đúng số
    if (isPureNumberWardQuery && queryNum) {
      const entryLeadingNum = entry.wardClean.match(/^(\d+[a-z]?)(?:\s|$)/i)?.[1]
      if (!entryLeadingNum || entryLeadingNum !== queryNum) {
        continue
      }
    }

    if (entry.wardNorm === norm || entry.wardClean === clean) {
      results.push({ entry, score: 1.0, exact: true })
      continue
    }

    // Kiểm tra toàn cụm từ trong wardClean (vd "cam ly" trong "cam ly - da lat")
    if (clean.length >= 3 && !isPureNumberWardQuery && containsWholeTerm(entry.wardClean, clean)) {
      results.push({ entry, score: 0.92, exact: false })
      continue
    }

    // Kiểm tra alias phường cũ
    let aliasScore = 0
    for (const alias of OLD_WARD_ALIASES) {
      if (
        normalizeVietnamese(alias.city) === entry.cityNorm
        && alias.keywords.some(kw => containsWholeTerm(norm, kw) || containsWholeTerm(clean, kw))
        && alias.wards.some(w => normalizeVietnamese(w) === entry.wardNorm)
      ) {
        aliasScore = 0.85
        break
      }
    }
    if (aliasScore > 0) {
      results.push({ entry, score: aliasScore, exact: false })
      continue
    }

    // Fuzzy Dice similarity
    const sim = Math.max(
      diceSimilarity(clean, entry.wardClean),
      diceSimilarity(norm, entry.wardNorm)
    )
    if (sim >= 0.68) {
      results.push({ entry, score: sim * 0.9, exact: false })
    }
  }

  return results.sort((a, b) => b.score - a.score)
}

/**
 * Đối chiếu mờ địa chỉ khách hàng với Catalog thật của Happy Trip.
 */
export async function resolveLocation(input: ResolveLocationInput): Promise<ResolveLocationResult> {
  const role: 'pickup' | 'dropoff' = input.role === 'dropoff' ? 'dropoff' : 'pickup'
  const cityQuery = (input.cityQuery || '').trim()
  const wardQuery = (input.wardQuery || '').trim()
  const detail = (input.detail || '').trim() || null

  const catalog = await getCachedLocationCatalog()

  if (!cityQuery && !wardQuery) {
    return {
      matched: false,
      needsClarification: true,
      role,
      resolvedCity: null,
      resolvedWard: null,
      resolvedDetail: detail,
      suggestions: catalog.cities.slice(0, 6).map(c => ({ city: c.name })),
      message: 'Chưa có thông tin tỉnh/thành phố hoặc phường/xã. Vui lòng hỏi tỉnh/thành phố trước.'
    }
  }

  const cityMatch = cityQuery
    ? matchCityFromCatalog(cityQuery, catalog.cities)
    : { city: null, oldAreaRule: null, subRegionKeyword: null, citySuggestions: [] }

  // Trường hợp A: Có cityQuery hợp lệ nhưng CHƯA có wardQuery
  if (cityMatch.city && !wardQuery) {
    const cityEntries = catalog.allEntries.filter(e => e.cityId === cityMatch.city!.id)

    // 1. Alias Vũng Tàu -> mặc định khớp Phường Vũng Tàu
    if (cityMatch.oldAreaRule?.autoResolveSingle) {
      const preferredWardName = cityMatch.oldAreaRule.wards[0]
      const preferredEntry = cityEntries.find(
        e => normalizeVietnamese(e.wardName) === normalizeVietnamese(preferredWardName)
      )
      if (preferredEntry) {
        const extraSuggestions = cityMatch.oldAreaRule.wards
          .map(w => cityEntries.find(e => normalizeVietnamese(e.wardName) === normalizeVietnamese(w)))
          .filter((e): e is CatalogWardEntry => Boolean(e))
          .map(e => ({ city: e.cityName, ward: e.wardName }))

        return {
          matched: true,
          needsClarification: false,
          role,
          resolvedCity: preferredEntry.cityName,
          resolvedWard: preferredEntry.wardName,
          resolvedDetail: detail,
          suggestions: extraSuggestions,
          message: `Đã xác nhận ${preferredEntry.wardName}, ${preferredEntry.cityName}.`
        }
      }
    }

    // 2. Alias quận cũ nhiều phường (vd Quận 3 -> Bàn Cờ / Xuân Hòa / Nhiêu Lộc)
    if (cityMatch.oldAreaRule && cityMatch.oldAreaRule.wards.length > 0) {
      const validSuggestions = cityMatch.oldAreaRule.wards
        .map(w => cityEntries.find(e => normalizeVietnamese(e.wardName) === normalizeVietnamese(w)))
        .filter((e): e is CatalogWardEntry => Boolean(e))
        .map(e => ({ city: e.cityName, ward: e.wardName }))

      return {
        matched: false,
        needsClarification: true,
        role,
        resolvedCity: cityMatch.city.name,
        resolvedWard: null,
        resolvedDetail: detail,
        suggestions: validSuggestions,
        message: `${cityMatch.oldAreaRule.note || ''} Vui lòng hỏi khách thuộc phường nào hoặc xin tên đường để xác định đúng phường.`.trim()
      }
    }

    // 3. Địa danh con trong tỉnh gộp (vd Đà Lạt, Bảo Lộc, Biên Hòa, Nha Trang...)
    if (cityMatch.subRegionKeyword) {
      const subMatches = cityEntries.filter(e =>
        containsWholeTerm(e.wardNorm, cityMatch.subRegionKeyword!)
      )
      if (subMatches.length === 1 && subMatches[0]) {
        return {
          matched: true,
          needsClarification: false,
          role,
          resolvedCity: subMatches[0].cityName,
          resolvedWard: subMatches[0].wardName,
          resolvedDetail: detail,
          suggestions: [{ city: subMatches[0].cityName, ward: subMatches[0].wardName }],
          message: `Đã xác nhận ${subMatches[0].wardName}, ${subMatches[0].cityName}.`
        }
      }
      if (subMatches.length > 1) {
        return {
          matched: false,
          needsClarification: true,
          role,
          resolvedCity: cityMatch.city.name,
          resolvedWard: null,
          resolvedDetail: detail,
          suggestions: subMatches.slice(0, 6).map(e => ({ city: e.cityName, ward: e.wardName })),
          message: `Đã xác nhận khu vực thuộc ${cityMatch.city.name}. Vui lòng hỏi thêm phường/xã cụ thể.`
        }
      }
    }

    // 4. Chỉ mới biết Tỉnh/Thành phố (vd TP Hồ Chí Minh) -> yêu cầu hỏi tiếp Phường/Xã
    return {
      matched: false,
      needsClarification: true,
      role,
      resolvedCity: cityMatch.city.name,
      resolvedWard: null,
      resolvedDetail: detail,
      suggestions: [],
      message: `Đã xác nhận ${cityMatch.city.name}. Vui lòng hỏi khách phường/xã tại ${cityMatch.city.name}.`
    }
  }

  // Trường hợp B: Có wardQuery (kèm hoặc không kèm cityQuery)
  if (wardQuery) {
    const scopedPool = cityMatch.city
      ? catalog.allEntries.filter(e => e.cityId === cityMatch.city!.id)
      : catalog.allEntries

    const scopedMatches = scoreWardMatches(wardQuery, scopedPool)

    // Kiểm tra mâu thuẫn khi khách nói quận/khu vực cũ (vd Quận 3) nhưng lại nêu phường không thuộc khu vực đó (vd Bến Thành)
    if (
      cityMatch.oldAreaRule
      && !cityMatch.oldAreaRule.autoResolveSingle
      && scopedMatches.length > 0
      && scopedMatches[0]
    ) {
      const bestWardNorm = scopedMatches[0].entry.wardNorm
      const belongsToOldArea = cityMatch.oldAreaRule.wards.some(
        w => normalizeVietnamese(w) === bestWardNorm
      )
      if (!belongsToOldArea) {
        const expectedSuggestions = cityMatch.oldAreaRule.wards
          .map(w => scopedPool.find(e => normalizeVietnamese(e.wardName) === normalizeVietnamese(w)))
          .filter((e): e is CatalogWardEntry => Boolean(e))
          .map(e => ({ city: e.cityName, ward: e.wardName }))

        return {
          matched: false,
          needsClarification: true,
          role,
          resolvedCity: cityMatch.city!.name,
          resolvedWard: null,
          resolvedDetail: detail,
          suggestions: [
            { city: scopedMatches[0].entry.cityName, ward: scopedMatches[0].entry.wardName },
            ...expectedSuggestions
          ],
          message: `${scopedMatches[0].entry.wardName} không thuộc khu vực ${cityQuery}. Vui lòng hỏi xác nhận lại khách muốn chọn ${scopedMatches[0].entry.wardName} hay một phường thuộc ${cityQuery}.`
        }
      }
    }

    // Nếu không tìm thấy trong city đã chọn, kiểm tra toàn catalog để phát hiện sai tỉnh/thành
    if (cityMatch.city && scopedMatches.length === 0) {
      const globalMatches = scoreWardMatches(wardQuery, catalog.allEntries)
      if (globalMatches.length > 0 && globalMatches[0]) {
        return {
          matched: false,
          needsClarification: true,
          role,
          resolvedCity: cityMatch.city.name,
          resolvedWard: null,
          resolvedDetail: detail,
          suggestions: globalMatches.slice(0, 5).map(m => ({
            city: m.entry.cityName,
            ward: m.entry.wardName
          })),
          message: `Không tìm thấy "${wardQuery}" trong ${cityMatch.city.name}. Gợi ý có thể khách muốn nói tới ${globalMatches[0].entry.wardName} (${globalMatches[0].entry.cityName}). Vui lòng xác nhận lại.`
        }
      }
    }

    const best = scopedMatches[0]
    const second = scopedMatches[1]

    if (best) {
      const exactMatches = scopedMatches.filter(m => m.exact)
      // Khớp duy nhất (exact duy nhất hoặc điểm vượt trội rõ ràng so với ứng viên thứ 2)
      if (
        exactMatches.length === 1
        || (!second && best.score >= 0.72)
        || (second && best.score >= 0.84 && best.score - second.score >= 0.08)
      ) {
        const chosen = exactMatches.length === 1 && exactMatches[0] ? exactMatches[0].entry : best.entry
        return {
          matched: true,
          needsClarification: false,
          role,
          resolvedCity: chosen.cityName,
          resolvedWard: chosen.wardName,
          resolvedDetail: detail,
          suggestions: [{ city: chosen.cityName, ward: chosen.wardName }],
          message: `Đã xác nhận ${chosen.wardName}, ${chosen.cityName}.`
        }
      }

      // Nhiều phường gần khớp / trùng tên ở nhiều tỉnh -> trả gợi ý để AI hỏi làm rõ
      const topCandidates = scopedMatches.slice(0, 5).map(m => ({
        city: m.entry.cityName,
        ward: m.entry.wardName
      }))

      return {
        matched: false,
        needsClarification: true,
        role,
        resolvedCity: cityMatch.city ? cityMatch.city.name : null,
        resolvedWard: null,
        resolvedDetail: detail,
        suggestions: topCandidates,
        message: `Tìm thấy nhiều phường/xã phù hợp với "${wardQuery}". Vui lòng hỏi khách xác nhận đúng địa điểm.`
      }
    }
  }

  // Không khớp tỉnh/thành lẫn phường/xã
  return {
    matched: false,
    needsClarification: true,
    role,
    resolvedCity: cityMatch.city ? cityMatch.city.name : null,
    resolvedWard: null,
    resolvedDetail: detail,
    suggestions: cityMatch.citySuggestions.map(c => ({ city: c.name })),
    message: cityMatch.city
      ? `Không tìm thấy phường/xã "${wardQuery}" trong ${cityMatch.city.name}. Vui lòng hỏi lại phường/xã rõ hơn.`
      : `Không nhận diện được tỉnh/thành "${cityQuery || wardQuery}" trong danh mục Happy Trip.`
  }
}
