<template>
  <div class="grid grid-cols-2 gap-2 text-left">
    <UFormField
      size="sm"
      :name="namePrefix ? `${namePrefix}_city` : undefined"
      class="col-span-1 w-full"
      :ui="{ error: 'text-xs text-left' }"
    >
      <USelectMenu
        v-model="selectedCityId"
        :ui="{ leadingIcon: 'text-primary' }"
        :items="filteredCities"
        label-key="name"
        value-key="id"
        :leading-icon="props.icon"
        placeholder="Tỉnh / TP"
        :search-input="{ placeholder: 'Tìm kiếm...' }"
        color="neutral"
        variant="outline"
        class="w-full"
        aria-label="Tỉnh / Thành phố"
        @update:model-value="onCityChange"
      />
    </UFormField>

    <UFormField
      size="sm"
      :name="namePrefix ? `${namePrefix}_dictrict` : undefined"
      class="col-span-1 w-full"
      :ui="{ error: 'text-xs text-left' }"
    >
      <USelectMenu
        v-model="selectedDistrictName"
        :items="availableDistrictNames"
        :ui="{ leadingIcon: 'text-primary' }"
        leading-icon="i-lucide-map"
        placeholder="Phường / Xã"
        :search-input="{ placeholder: 'Tìm kiếm...' }"
        :disabled="!selectedCityId"
        color="neutral"
        variant="outline"
        class="w-full"
        aria-label="Phường / Xã"
        @update:model-value="onDistrictChange"
      />
    </UFormField>

    <UFormField
      size="sm"
      :name="namePrefix ? `${namePrefix}_address_1` : undefined"
      class="col-span-2 w-full"
      :ui="{ error: 'text-xs text-left' }"
    >
      <UInput
        v-model="detailAddress"
        leading-icon="i-lucide-house"
        :ui="{ leadingIcon: 'text-primary' }"
        placeholder="Số nhà, tên đường..."
        :disabled="!selectedDistrictName"
        color="neutral"
        variant="outline"
        class="w-full"
        @blur="onAddressBlur"
        @update:model-value="(val) => emit('update:address', String(val || ''))"
      />
    </UFormField>
  </div>
</template>

<script lang="ts" setup>
const props = defineProps<{
  icon: string
  label: string
  placeholder: string
  province: string
  city: string
  address: string
  namePrefix: string
  excludeDistrict: string
}>()

const emit = defineEmits<{
  (e: 'update:province', value: string): void
  (e: 'update:city', value: string): void
  (e: 'update:address', value: string): void
  (e: 'addressBlur'): void
}>()

// ─── dùng composable để cache city data ───
const { cities, fetchCities, fetchCityDetail, getCachedCityDetail } = useCityData()

// ─── dùng id để USelectMenu khớp kiểu giá trị emit ra ───
const selectedCityId = ref<string>('')
const selectedDistrictName = ref<string>(props.province || '')
const detailAddress = ref(props.address || '')
// Chỉ bật khi NGƯỜI DÙNG vừa đổi thành phố -> mới tự chọn phường đầu tiên
const pendingAutoDistrict = ref(false)

// So khớp tên thành phố linh hoạt: "TP.HCM" ≈ "TP Hồ Chí Minh", "Vũng Tàu" ≈ "TP Hồ Chí Minh"
const normCityText = (s: string) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

const findCityByPropName = (cityList: Array<{ id: string, name: string }>, cityName: string) => {
  const target = normCityText(cityName)
  if (!target) return undefined

  // 1. Khớp chính xác (đã chuẩn hóa)
  const exact = cityList.find(c => normCityText(c.name) === target)
  if (exact) return exact

  // 2. Alias TP.HCM
  const isHcm = /\b(hcm|ho chi minh|sai gon|tphcm)\b/.test(target)
  if (isHcm) {
    return cityList.find(c => /\b(ho chi minh|sai gon|hcm)\b/.test(normCityText(c.name)))
  }

  // 3. Alias Vũng Tàu / Bà Rịa (catalog nằm trong TP Hồ Chí Minh)
  const isVungTau = /\b(vung tau|ba ria|brvt)\b/.test(target)
  if (isVungTau) {
    return cityList.find(c => /\b(ho chi minh|sai gon|hcm)\b/.test(normCityText(c.name)))
  }

  // 4. Khớp chứa (một chiều) — "Đồng Nai" với "Tỉnh Đồng Nai"
  return cityList.find((c) => {
    const n = normCityText(c.name)
    return n.includes(target) || target.includes(n)
  })
}

const cityData = computed(() => {
  if (!selectedCityId.value) return null
  return getCachedCityDetail(selectedCityId.value)
})

onMounted(async () => {
  await fetchCities()
  if (props.city && cities.value && cities.value.length > 0) {
    const city = findCityByPropName(cities.value, props.city)
    if (city && selectedCityId.value !== city.id) {
      selectedCityId.value = city.id
      await fetchCityDetail(city.id)
    }
  }
})

watch(() => cities.value, async (newCities) => {
  // Khi cities load xong, nếu có props.city thì set selectedCityId
  if (newCities && newCities.length > 0 && props.city) {
    const city = findCityByPropName(newCities, props.city)
    if (city && selectedCityId.value !== city.id) {
      selectedCityId.value = city.id
      await fetchCityDetail(city.id)
    }
  }
})

const filteredCities = computed(() => {
  if (!cities.value) return []
  return [...cities.value].sort((a, b) => {
    const nameA = a.name.trim().toLowerCase()
    const nameB = b.name.trim().toLowerCase()

    // 1. Đưa Thành phố Hồ Chí Minh lên vị trí đầu tiên
    const isHcmA = nameA.includes('hồ chí minh') || nameA.includes('sai gon') || nameA.includes('sài gòn')
    const isHcmB = nameB.includes('hồ chí minh') || nameB.includes('sai gon') || nameB.includes('sài gòn')
    if (isHcmA && !isHcmB) return -1
    if (!isHcmA && isHcmB) return 1

    // 2. Đưa Thành phố Cần Thơ lên vị trí thứ hai
    const isCanThoA = nameA.includes('cần thơ') || nameA.includes('can tho')
    const isCanThoB = nameB.includes('cần thơ') || nameB.includes('can tho')
    if (isCanThoA && !isCanThoB) return -1
    if (!isCanThoA && isCanThoB) return 1

    // 3. Các tỉnh/thành phố khác sắp xếp theo bảng chữ cái Tiếng Việt
    return a.name.localeCompare(b.name, 'vi')
  })
})

const availableDistrictNames = computed(() => {
  return (
    cityData.value?.districts
      ?.filter(d => d.status && d.name !== props.excludeDistrict)
      .map(d => d.name) ?? []
  )
})

// Khớp tên phường linh hoạt để hiển thị đúng giá trị AI trích xuất
// (vd: "Phường Bàn Cờ" ≈ "Bàn Cờ", "Phường 1" ≈ "Phường 1")
function matchDistrictName(rawName: string, districts: string[]): string {
  const value = String(rawName || '').trim()
  if (!value) return ''

  if (districts.includes(value)) return value

  const target = normCityText(value)
  if (!target) return ''

  const exact = districts.find(d => normCityText(d) === target)
  if (exact) return exact

  return districts.find((d) => {
    const n = normCityText(d)
    return n.includes(target) || target.includes(n)
  }) || ''
}

// Tự động chọn phường/xã CHỈ khi người dùng vừa đổi thành phố.
// Khi dữ liệu do AI/route điền sẵn, chỉ đồng bộ hiển thị — KHÔNG emit,
// tránh việc form tự động ghi đè và khóa trường (AI không điền được nữa).
watch(availableDistrictNames, (districts) => {
  if (!districts || districts.length === 0) return

  const target = selectedDistrictName.value || props.province

  if (target) {
    const matched = matchDistrictName(target, districts)
    if (matched) {
      if (selectedDistrictName.value !== matched) {
        selectedDistrictName.value = matched
      }
      return
    }
  }

  if (!pendingAutoDistrict.value) return

  const firstDistrict = districts[0]
  if (firstDistrict) {
    selectedDistrictName.value = firstDistrict
    pendingAutoDistrict.value = false
    emit('update:province', firstDistrict)
  }
})

async function onCityChange(cityId: string) {
  pendingAutoDistrict.value = true
  selectedDistrictName.value = ''
  detailAddress.value = ''
  emit('update:province', '')
  emit('update:address', '')

  const city = cities.value?.find(c => c.id === cityId)
  if (city) {
    emit('update:city', city.name)
    await fetchCityDetail(cityId)
  }
}

function onDistrictChange(district: string) {
  emit('update:province', district)
  detailAddress.value = ''
  emit('update:address', '')
}

function onAddressBlur() {
  if (detailAddress.value !== (props.address || '')) {
    emit('update:address', detailAddress.value)
  }
  emit('addressBlur')
}

watch(() => props.address, (val) => {
  if (val !== detailAddress.value) {
    detailAddress.value = val || ''
  }
}, { immediate: true })

watch(() => props.city, async (val) => {
  if (!val) {
    selectedCityId.value = ''
    selectedDistrictName.value = ''
  } else {
    // Nếu cities đã load, tìm và set ngay
    if (cities.value && cities.value.length > 0) {
      const city = findCityByPropName(cities.value, val)
      if (city) {
        selectedCityId.value = city.id
        await fetchCityDetail(city.id)
      }
    }
    // Nếu cities chưa load, watch trên cities.value sẽ handle
  }
})

watch(() => props.province, (val) => {
  if (val !== selectedDistrictName.value) {
    selectedDistrictName.value = val || ''
  }
}, { immediate: true })
</script>
