export interface ContactChannel {
  id: 'zalo' | 'messenger' | 'phone'
  label: string
  subtitle: string
  icon: string
  href: string
  bg: string
  external: boolean
}

export const CONTACT_HOTLINE_DISPLAY = '0972 970 000'
export const CONTACT_HOTLINE_HREF = 'tel:0972970000'

export const CONTACT_CHANNELS: ContactChannel[] = [
  {
    id: 'zalo',
    label: 'Chat Zalo',
    subtitle: 'Nhắn tin trực tiếp với CSKH qua Zalo',
    icon: 'i-simple-icons-zalo',
    href: 'https://zalo.me/0972970000',
    bg: 'bg-blue-500 hover:bg-blue-600',
    external: true
  },
  {
    id: 'messenger',
    label: 'Chat Messenger',
    subtitle: 'Nhắn tin qua Fanpage Happy Trip',
    icon: 'i-simple-icons-messenger',
    href: 'https://www.facebook.com/share/17kFPUGXDn/',
    bg: 'bg-gradient-to-br from-purple-500 via-pink-500 to-orange-400',
    external: true
  },
  {
    id: 'phone',
    label: 'Gọi ngay',
    subtitle: `Hotline CSKH 24/7: ${CONTACT_HOTLINE_DISPLAY}`,
    icon: 'i-lucide-phone',
    href: CONTACT_HOTLINE_HREF,
    bg: 'bg-primary hover:bg-orange-600',
    external: false
  }
]
