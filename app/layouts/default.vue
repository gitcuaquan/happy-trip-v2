<template>
  <div>
    <Header />
    <UMain>
      <slot />
    </UMain>
    <Footer />
    <ClientOnly>
      <VoiceBookingModal v-model="isVoiceModalOpen" />
    </ClientOnly>
  </div>
</template>

<script lang="ts" setup>
import VoiceBookingModal from '~/components/ai-voice/VoiceBookingModal.vue'
import { useVoiceModalState } from '~/composables/useTripVoice'

const isVoiceModalOpen = useVoiceModalState()
</script>

<style></style>
