// react-native-tvos 0.83's Gradle plugin asks for foojay-resolver 0.5.0, which
// fails on Gradle 9 (it names a JDK vendor Gradle 9 removed). 1.0.0 works on both.
import { readFileSync, writeFileSync } from 'node:fs';

const file = new URL('../node_modules/@react-native/gradle-plugin/settings.gradle.kts', import.meta.url);
const text = readFileSync(file, 'utf8');
const fixed = text.replace('foojay-resolver-convention").version("0.5.0")', 'foojay-resolver-convention").version("1.0.0")');
if (fixed !== text) writeFileSync(file, fixed);
