# Due dates for required tasks

At five minutes past every hour, `onboardingDay.saveToday` (`convex/onboardingDay.ts`, called from `convex/crons.ts`) stores which day it is in Texas, as "YYYY-MM-DD", in the `onboardingDay` row of `shopSettings`; it writes only when the day has changed, so once a day, shortly after midnight, and nothing reads it yet.
