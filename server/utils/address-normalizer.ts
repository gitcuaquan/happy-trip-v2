export interface BookingFormFields {
  pickupArea: string
  pickupWard: string
  pickupDetail: string
  dropoffArea: string
  dropoffWard: string
  dropoffDetail: string
  date: string
  time: string
  car: string
  passengers: string
  notes: string
  customer_name?: string
  customer_phone?: string
  [key: string]: string | undefined
}

/**
 * Loại bỏ dấu tiếng Việt, chuyển về chữ thường và chuẩn hóa khoảng trắng
 */
export function normalizeVietnamese(s: string | null | undefined): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesWholeTerm(haystack: string, term: string): boolean {
  if (!haystack || !term) return false
  if (haystack === term) return true
  const pattern = new RegExp(`(?:^|\\s|[,.\\-/])${escapeRegExp(term)}(?:$|\\s|[,.\\-/])`)
  return pattern.test(haystack)
}

/**
 * Chuẩn hóa tên thành phố / tỉnh khi đã có từ khóa tỉnh/thành rõ ràng.
 * Không tự điền mặc định khi chuỗi rỗng hoặc mơ hồ.
 */
export function normalizeCityName(cityName: string | null | undefined): string {
  const norm = normalizeVietnamese(cityName)
  if (!norm) return ''

  if (/\b(hcm|tp hcm|tphcm|ho chi minh|sai gon|vung tau|brvt|ba ria|con dao|binh duong|thu dau mot|di an|thuan an)\b/.test(norm)) {
    return 'TP Hồ Chí Minh'
  }
  if (/\b(lam dong|da lat|bao loc|binh thuan|phan thiet|mui ne|dak nong|gia nghia)\b/.test(norm)) {
    return 'Tỉnh Lâm Đồng'
  }
  if (/\b(can tho|soc trang|hau giang)\b/.test(norm)) {
    return 'TP Cần Thơ'
  }
  if (/\b(vinh long|ben tre|tra vinh)\b/.test(norm)) {
    return 'Tỉnh Vĩnh Long'
  }
  if (/\b(tay ninh|long an|tan an)\b/.test(norm)) {
    return 'Tỉnh Tây Ninh'
  }
  if (/\b(dong nai|bien hoa|long khanh|binh phuoc|dong xoai)\b/.test(norm)) {
    return 'Tỉnh Đồng Nai'
  }
  if (/\b(khanh hoa|nha trang|cam ranh|ninh thuan|phan rang)\b/.test(norm)) {
    return 'Tỉnh Khánh Hòa'
  }
  if (/\b(gia lai|pleiku|binh dinh|quy nhon)\b/.test(norm)) {
    return 'Tỉnh Gia Lai'
  }
  if (/\b(dong thap|cao lanh|sa dec|tien giang|my tho)\b/.test(norm)) {
    return 'Tỉnh Đồng Tháp'
  }
  if (/\b(dak lak|buon ma thuot|phu yen|tuy hoa)\b/.test(norm)) {
    return 'Tỉnh Đắk Lắk'
  }
  if (/\b(ca mau|bac lieu)\b/.test(norm)) {
    return 'Tỉnh Cà Mau'
  }
  if (/\b(an giang|long xuyen|chau doc|kien giang|rach gia|phu quoc)\b/.test(norm)) {
    return 'Tỉnh An Giang'
  }

  return cityName?.trim() || ''
}

/**
 * Danh sách map các phường phổ biến để chuẩn hóa có dấu đúng format
 */
const KNOWN_WARDS: Record<string, string> = {
  'ban co': 'Phường Bàn Cờ',
  'ben thanh': 'Phường Bến Thành',
  'xuan hoa': 'Phường Xuân Hòa',
  'nhieu loc': 'Phường Nhiêu Lộc',
  'vung tau': 'Phường Vũng Tàu',
  'tam thang': 'Phường Tam Thắng',
  'rach dua': 'Phường Rạch Dừa',
  'phuoc thang': 'Phường Phước Thắng',
  'ba ria': 'Phường Bà Rịa',
  'sai gon': 'Phường Sài Gòn',
  'tan dinh': 'Phường Tân Định',
  'cau ong lanh': 'Phường Cầu Ông Lãnh',
  'an dong': 'Phường An Đông',
  'an lac': 'Phường An Lạc',
  'an phu': 'Phường An Phú',
  'an khanh': 'Phường An Khánh',
  'phuong 1': 'Phường 1',
  'phuong 2': 'Phường 2',
  'phuong 3': 'Phường 3',
  'phuong 4': 'Phường 4',
  'phuong 5': 'Phường 5'
}

/**
 * Chuẩn hóa tên Phường/Xã/Thị trấn bằng so khớp chính xác hoặc word-boundary.
 * Tránh lỗi includes() làm "Phường 10" biến thành "Phường 1".
 */
export function normalizeWardName(wardName: string | null | undefined): string {
  const original = wardName?.trim() || ''
  const norm = normalizeVietnamese(original)
  if (!norm) return ''

  // Tách tiền tố Phường / Xã / Thị trấn / Đặc khu (hỗ trợ cả p.10, p10)
  const numberedMatch = norm.match(/^(?:phuong|p\.?)\s*(\d+[a-z]?)$/i)
  if (numberedMatch?.[1]) {
    return `Phường ${numberedMatch[1].toUpperCase()}`
  }

  const clean = norm
    .replace(/^(?:phuong|xa|thi tran|dac khu|p\.?|x\.?|tt\.?)\s+/i, '')
    .trim()

  // 1. Ưu tiên khớp chính xác trên clean hoặc norm
  for (const [key, formatted] of Object.entries(KNOWN_WARDS)) {
    if (clean === key || norm === key) {
      return formatted
    }
  }

  // 2. Fallback word-boundary (không bao giờ match "phuong 1" trong "phuong 10")
  for (const [key, formatted] of Object.entries(KNOWN_WARDS)) {
    if (matchesWholeTerm(clean, key) || matchesWholeTerm(norm, key)) {
      return formatted
    }
  }

  // 3. Nếu đã có tiền tố hành chính rõ ràng thì giữ nguyên
  if (/^(?:phường|xã|thị trấn|đặc khu)\b/i.test(original)) {
    return original
  }

  // 4. Chuẩn hóa tiền tố viết tắt p./p
  const strippedOriginal = original.replace(/^(?:phường|phuong|p\.?)\s+/i, '').trim()
  return strippedOriginal ? `Phường ${strippedOriginal}` : ''
}

/**
 * Làm sạch và chuẩn hóa định dạng dữ liệu đặt xe.
 * Không gán cứng địa chỉ thử nghiệm hay ép mặc định tuyến HCM–Vũng Tàu.
 */
export function sanitizeBookingFields(fields: Partial<BookingFormFields>): BookingFormFields {
  const result: BookingFormFields = {
    pickupArea: fields.pickupArea?.trim() || '',
    pickupWard: fields.pickupWard?.trim() || '',
    pickupDetail: fields.pickupDetail?.trim() || '',
    dropoffArea: fields.dropoffArea?.trim() || '',
    dropoffWard: fields.dropoffWard?.trim() || '',
    dropoffDetail: fields.dropoffDetail?.trim() || '',
    date: fields.date?.trim() || '',
    time: fields.time?.trim() || '',
    car: fields.car?.trim() || '',
    passengers: fields.passengers?.trim() || '',
    notes: fields.notes?.trim() || '',
    customer_name: fields.customer_name?.trim() || '',
    customer_phone: fields.customer_phone?.trim() || ''
  }

  if (result.pickupWard) {
    result.pickupWard = normalizeWardName(result.pickupWard)
  }
  if (result.dropoffWard) {
    result.dropoffWard = normalizeWardName(result.dropoffWard)
  }

  // Chuẩn hóa loại xe hợp lệ (5 chỗ hoặc 7 chỗ)
  if (result.car) {
    if (result.car.includes('7')) {
      result.car = '7 chỗ'
    } else if (result.car.includes('5')) {
      result.car = '5 chỗ'
    } else {
      result.car = ''
    }
  }

  // Chuẩn hóa ngày (YYYY-MM-DD)
  if (result.date && !/^\d{4}-\d{2}-\d{2}$/.test(result.date)) {
    result.date = ''
  }

  // Chuẩn hóa giờ (HH:MM 24h)
  if (result.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(result.time)) {
    const timeMatch = result.time.match(/(\d{1,2}):(\d{2})/)
    if (timeMatch?.[1] && timeMatch[2]) {
      const hh = Number(timeMatch[1])
      const mm = Number(timeMatch[2])
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        result.time = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
      } else {
        result.time = ''
      }
    } else {
      result.time = ''
    }
  }

  return result
}
