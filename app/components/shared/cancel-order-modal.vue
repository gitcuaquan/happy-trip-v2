<template>
  <UModal
    v-model:open="isOpen"
    :dismissible="!isLoading"
    :title="modalTitle"
    :ui="{
      content: step === 'cancel'
        ? 'w-[calc(100vw-1.5rem)] sm:max-w-md rounded-2xl bg-white text-slate-900 shadow-2xl overflow-hidden p-0 divide-y-0'
        : 'w-[calc(100vw-1.5rem)] sm:max-w-md rounded-3xl bg-[#1c1c1e] text-white ring-1 ring-white/10 shadow-2xl overflow-hidden p-0 divide-y-0',
      overlay: 'bg-slate-950/65 backdrop-blur-[2px]'
    }"
  >
    <template #content>
      <!-- BƯỚC 1: CẢNH BÁO AN TOÀN -->
      <div
        v-if="step === 'warning'"
        class="relative p-5 sm:p-6 text-white"
      >
        <button
          type="button"
          class="absolute right-4 top-4 inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
          aria-label="Đóng"
          @click="close"
        >
          <UIcon
            name="i-lucide-x"
            class="size-4"
          />
        </button>

        <div class="flex flex-col items-center text-center pt-1">
          <div class="flex size-14 items-center justify-center rounded-2xl bg-orange-500/15 text-orange-400 ring-1 ring-orange-400/30">
            <UIcon
              name="i-lucide-shield-alert"
              class="size-7"
            />
          </div>

          <h3 class="mt-4 text-lg sm:text-xl font-extrabold tracking-tight text-white">
            VÌ SỰ AN TOÀN CỦA ANH/CHỊ!
          </h3>

          <p class="mt-2 text-sm font-bold text-orange-300">
            Không nên hủy đơn để đi riêng với tài xế.
          </p>

          <div class="mt-4 space-y-2.5 text-left text-xs sm:text-sm leading-relaxed text-zinc-300 rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
            <p>
              Khi đi ngoài Happy Trip, bên em không thể xác minh xe nào, ai đang chở mình và lịch trình di chuyển để hỗ trợ kịp thời khi có sự cố.
            </p>
            <p>
              Nếu thay đổi lịch trình, anh/chị có thể yêu cầu điều chỉnh chuyến đi mà không cần hủy đơn.
            </p>
          </div>

          <div class="mt-5 flex w-full flex-col gap-2.5">
            <button
              type="button"
              class="inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#ea580c] px-4 text-sm font-bold text-white shadow-sm transition-colors hover:bg-[#c2410c]"
              @click="step = 'channels'"
            >
              <UIcon
                name="i-lucide-calendar-sync"
                class="size-4 shrink-0"
              />
              <span>YÊU CẦU ĐỔI LỊCH TRÌNH</span>
            </button>

            <button
              type="button"
              class="inline-flex min-h-11 w-full cursor-pointer items-center justify-center rounded-xl border border-zinc-700 bg-transparent px-4 text-sm font-semibold text-zinc-200 transition-colors hover:bg-white/5 hover:border-zinc-500"
              @click="step = 'cancel'"
            >
              Tiếp tục hủy chuyến
            </button>
          </div>

          <p class="mt-4 text-xs text-zinc-400">
            Hotline/Zalo CSKH:
            <a
              :href="CONTACT_HOTLINE_HREF"
              class="font-semibold text-orange-300 hover:underline"
            >
              {{ CONTACT_HOTLINE_DISPLAY }}
            </a>
          </p>
        </div>
      </div>

      <!-- BƯỚC 2A: CHỌN KÊNH LIÊN LẠC ĐỔI LỊCH TRÌNH -->
      <div
        v-else-if="step === 'channels'"
        class="relative p-5 sm:p-6 text-white"
      >
        <button
          type="button"
          class="absolute right-4 top-4 inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
          aria-label="Đóng"
          @click="close"
        >
          <UIcon
            name="i-lucide-x"
            class="size-4"
          />
        </button>

        <div class="pr-8">
          <p class="text-xs font-bold uppercase tracking-wider text-orange-400">
            Hỗ trợ điều chỉnh chuyến đi
          </p>
          <h3 class="mt-1 text-lg font-extrabold text-white">
            Chọn kênh liên hệ CSKH
          </h3>
          <p class="mt-1 text-xs sm:text-sm text-zinc-300">
            Nhắn hoặc gọi trực tiếp để nhân viên hỗ trợ đổi giờ đón, điểm đón/trả nhanh chóng mà không cần hủy đơn.
          </p>
        </div>

        <div class="mt-4 space-y-2.5">
          <a
            v-for="channel in CONTACT_CHANNELS"
            :key="channel.id"
            :href="channel.href"
            :target="channel.external ? '_blank' : undefined"
            :rel="channel.external ? 'noopener noreferrer' : undefined"
            class="flex items-center gap-3 rounded-2xl bg-white/5 p-3.5 ring-1 ring-white/10 transition-colors hover:bg-white/10"
          >
            <span
              class="flex size-10 shrink-0 items-center justify-center rounded-xl text-white shadow-sm"
              :class="channel.bg"
            >
              <UIcon
                :name="channel.icon"
                class="size-5"
              />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-bold text-white">{{ channel.label }}</span>
              <span class="block truncate text-xs text-zinc-400">{{ channel.subtitle }}</span>
            </span>
            <UIcon
              name="i-lucide-chevron-right"
              class="size-4 shrink-0 text-zinc-400"
            />
          </a>
        </div>

        <div class="mt-5 flex items-center gap-2.5">
          <button
            type="button"
            class="inline-flex min-h-10 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-zinc-700 px-3 text-sm font-semibold text-zinc-200 transition-colors hover:bg-white/5"
            @click="step = 'warning'"
          >
            <UIcon
              name="i-lucide-arrow-left"
              class="size-4"
            />
            <span>Quay lại</span>
          </button>
          <button
            type="button"
            class="inline-flex min-h-10 flex-1 cursor-pointer items-center justify-center rounded-xl bg-white/10 px-3 text-sm font-semibold text-white transition-colors hover:bg-white/15"
            @click="close"
          >
            Đóng
          </button>
        </div>
      </div>

      <!-- BƯỚC 2B: FORM CHỌN LÝ DO HỦY CHUYẾN -->
      <div
        v-else
        class="p-5 sm:p-6 bg-white text-slate-900"
      >
        <div class="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <h3 class="text-base font-bold text-slate-900">
            Xác nhận hủy chuyến
          </h3>
          <button
            type="button"
            :disabled="isLoading"
            class="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
            aria-label="Đóng"
            @click="close"
          >
            <UIcon
              name="i-lucide-x"
              class="size-4"
            />
          </button>
        </div>

        <div class="mt-4 space-y-4">
          <p class="text-sm text-slate-600">
            Bạn có chắc chắn muốn hủy chuyến này không? Vui lòng cho chúng tôi biết lý do để cải thiện dịch vụ.
          </p>

          <!-- Gợi ý lý do hủy -->
          <div class="space-y-1.5">
            <p class="text-xs font-bold text-slate-500 uppercase tracking-widest">
              Lý do hủy
            </p>
            <div class="flex flex-wrap gap-2">
              <UButton
                v-for="reason in cancelReasons"
                :key="reason"
                size="xs"
                :color="selectedReason === reason ? 'primary' : 'neutral'"
                :variant="selectedReason === reason ? 'solid' : 'outline'"
                class="text-xs cursor-pointer"
                @click="selectReason(reason)"
              >
                {{ reason }}
              </UButton>
            </div>
          </div>

          <!-- Ghi chú bổ sung -->
          <UFormField
            label=""
            size="sm"
          >
            <template #label>
              <span class="text-xs font-bold text-slate-500 uppercase tracking-widest">Ghi chú thêm (không bắt buộc)</span>
            </template>
            <UTextarea
              v-model="cancelNote"
              placeholder="Nhập lý do hoặc ghi chú thêm..."
              :rows="3"
              :maxrows="5"
              autoresize
              :maxlength="300"
              class="w-full"
              :ui="{ base: 'text-sm' }"
            />
          </UFormField>
        </div>

        <div class="mt-5 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-arrow-left"
            label="Quay lại"
            :disabled="isLoading"
            class="cursor-pointer"
            @click="step = 'warning'"
          />
          <div class="flex items-center gap-2 ml-auto">
            <UButton
              color="neutral"
              variant="outline"
              label="Thoát"
              :disabled="isLoading"
              class="cursor-pointer"
              @click="close"
            />
            <UButton
              color="error"
              label="Hủy chuyến"
              :loading="isLoading"
              :disabled="!finalNote"
              class="cursor-pointer"
              @click="confirm"
            />
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>

<script lang="ts" setup>
import {
  CONTACT_CHANNELS,
  CONTACT_HOTLINE_DISPLAY,
  CONTACT_HOTLINE_HREF
} from '~/constants/contact-channels'

interface Props {
  modelValue: boolean
  isLoading?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  isLoading: false
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'confirm', note: string): void
  (e: 'cancel'): void
}>()

const step = ref<'warning' | 'channels' | 'cancel'>('warning')

const cancelReasons = [
  'Thay đổi lịch trình',
  'Đặt nhầm điểm đón/trả',
  'Tìm được phương tiện khác',
  'Giá không phù hợp',
  'Lý do cá nhân'
]

const selectedReason = ref('')
const cancelNote = ref('')

const modalTitle = computed(() => {
  if (step.value === 'channels') return 'Chọn kênh liên hệ CSKH'
  if (step.value === 'cancel') return 'Xác nhận hủy chuyến'
  return 'Vì sự an toàn của anh/chị'
})

const finalNote = computed(() => {
  const parts: string[] = []
  if (selectedReason.value) parts.push(selectedReason.value)
  if (cancelNote.value.trim()) parts.push(cancelNote.value.trim())
  return parts.join(' - ')
})

const isOpen = computed({
  get: () => props.modelValue,
  set: val => emit('update:modelValue', val)
})

function selectReason(reason: string) {
  selectedReason.value = selectedReason.value === reason ? '' : reason
}

function close() {
  emit('update:modelValue', false)
  emit('cancel')
  resetForm()
}

function confirm() {
  emit('confirm', finalNote.value)
}

function resetForm() {
  step.value = 'warning'
  selectedReason.value = ''
  cancelNote.value = ''
}

watch(isOpen, (val) => {
  step.value = 'warning'
  if (!val) resetForm()
})
</script>
