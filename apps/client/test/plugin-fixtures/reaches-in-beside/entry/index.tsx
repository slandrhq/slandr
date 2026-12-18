// A client plugin whose entry is clean but whose other folder isn't (CI's client step): `shared/` beside the entry's
// folder, as Candr Insights lays out `client/` and `shared/`, imports Slandr's own code. The build must stop on it too.
import { words } from '../shared/words'

console.log(words)
