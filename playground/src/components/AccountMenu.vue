<template>
  <!-- dbml.db: sign in / sign up / sign out. Accounts are CoinPay sign-ins (OAuth 2.1);
       passwords and password resets live at CoinPay. -->
  <div class="flex items-center">
    <a
      v-if="!loading && !account"
      :href="signinHref"
      class="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-full bg-blue-600 text-white hover:bg-blue-700 whitespace-nowrap no-underline"
      title="Sign in or create an account with CoinPay"
    >
      <PhSignIn class="w-3.5 h-3.5" />
      Sign in
    </a>
    <VDropdown
      v-else-if="account"
      :distance="6"
      placement="bottom-end"
      :arrow-padding="0"
      no-auto-focus
    >
      <button
        class="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium border border-gray-300 rounded-full cursor-pointer text-gray-700 hover:bg-gray-50"
        :aria-label="`Signed in as ${account.name}`"
      >
        <PhUserCircle class="w-4 h-4" />
        <span class="hidden md:inline max-w-[10rem] truncate">{{ account.name }}</span>
        <span class="text-gray-500">{{ dollars(account.balance_cents) }}</span>
      </button>
      <template #popper="{ hide }">
        <div class="py-2 min-w-[15rem] text-xs text-gray-700">
          <p class="px-3 pb-2">
            Signed in as <strong>{{ account.name }}</strong><br>
            Balance {{ dollars(account.balance_cents) }}
          </p>
          <a
            v-if="!account.coinpay"
            :href="signinHref"
            class="block px-3 py-1.5 hover:bg-gray-50 no-underline text-gray-700"
          >Link a CoinPay account (sign in on any device)</a>
          <a
            href="/ask"
            class="block px-3 py-1.5 hover:bg-gray-50 no-underline text-gray-700"
          >Questions and top-ups</a>
          <a
            v-if="account.coinpay"
            href="https://coinpayportal.com/"
            target="_blank"
            rel="noopener"
            class="block px-3 py-1.5 hover:bg-gray-50 no-underline text-gray-700"
          >CoinPay account (password, email)</a>
          <button
            class="w-full text-left px-3 py-1.5 hover:bg-gray-50 cursor-pointer"
            @click="signOut(); hide()"
          >
            Sign out
          </button>
        </div>
      </template>
    </VDropdown>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { PhSignIn, PhUserCircle } from '@phosphor-icons/vue';
import {
  API, me, signout, type Account,
} from '@/services/dbmldb';

const emit = defineEmits<{ error: [message: string] }>();

const account = ref<Account | null>(null);
const loading = ref(true);
const signinHref = computed(() => `${API}/signin?next=${encodeURIComponent('/playground/')}`);
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

async function signOut () {
  await signout().catch(() => null);
  account.value = null;
}

onMounted(async () => {
  // A failed CoinPay sign-in comes back as ?signin_error=...; show it once, then clean the URL.
  const url = new URL(window.location.href);
  const err = url.searchParams.get('signin_error');
  if (err) {
    emit('error', err);
    url.searchParams.delete('signin_error');
    history.replaceState(history.state, '', url.toString());
  }
  account.value = await me();
  loading.value = false;
});
</script>
