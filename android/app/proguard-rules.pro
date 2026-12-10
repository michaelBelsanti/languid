# R8 for the release build. Compose, WorkManager and AndroidX ship their own keep rules; the app uses
# no reflection, so nothing of its own needs keeping. Keep line numbers for readable crash traces.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
