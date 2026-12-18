// @slandr/plugin/tailwind: the Theming Interface as a Tailwind preset (tailwind.js). A Tailwind config's `presets` entry.
/** @since 0.9.21 */
declare const preset: {
  theme: {
    extend: {
      colors: Record<string, string | Record<string, string>>
      textColor: Record<string, string | Record<string, string>>
      borderRadius: Record<string, string>
      fontFamily: Record<string, string[]>
    }
  }
}
export default preset
