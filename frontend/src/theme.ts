import { alpha, createTheme, type PaletteMode } from '@mui/material/styles'

// Fux 设计语言「工位 / Signal Desk」：暖纸画布、墨色机架、安全橙活跃信号；
// 方角、细线与等宽编号构成工作台般的精密感，状态用信号灯而非彩色胶囊表达。

export const DISPLAY_FONT =
  '"Bahnschrift", "DIN Alternate", "Arial Narrow", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
export const BODY_FONT =
  '"Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif'
export const MONO_FONT =
  '"Cascadia Mono", "SFMono-Regular", "Consolas", "Liberation Mono", "Courier New", monospace'

/** 品牌信号色：不随主题改变，用于标志与脉冲点。 */
export const SIGNAL = '#E8501F'

export const SHELL = {
  light: { bg: '#171812', text: '#D9D5C7', muted: '#8B8879', line: 'rgba(244,241,230,0.10)' },
  dark: { bg: '#0B0C08', text: '#D9D5C7', muted: '#82806F', line: 'rgba(244,241,230,0.08)' },
} as const

// 泳道 / 状态强调色（用于圆点与信号条，明暗主题都可辨识）
export const LANE_ACCENT: Record<string, string> = {
  planning: '#989484',
  ready: '#2F9BA8',
  work: '#E8501F',
  review: '#6579D9',
  blocked: '#D85043',
  done: '#4CA66C',
  archived: '#989484',
}
export const STATUS_ACCENT: Record<string, string> = {
  planning: '#777466',
  ready: '#17707A',
  in_progress: '#C93B0E',
  review: '#3455C8',
  blocked: '#C62828',
  done: '#2E7D4F',
  archived: '#777466',
  cancelled: '#777466',
}

export const createAppTheme = (mode: PaletteMode) => {
  const dark = mode === 'dark'
  const ink = dark ? '#ECE9DD' : '#171913'
  const paper = dark ? '#191A14' : '#FBFAF5'
  const canvas = dark ? '#11120D' : '#F1EFE7'
  const secondary = dark ? '#A5A291' : '#6D6B5F'

  return createTheme({
    palette: {
      mode,
      primary: dark
        ? { main: '#FF6B35', light: '#FF9166', dark: '#D94E1B', contrastText: '#15160F' }
        : { main: '#C93B0E', light: '#E8501F', dark: '#A62E08', contrastText: '#FFF9F2' },
      secondary: dark
        ? { main: '#8CA3FF', light: '#B0C0FF', dark: '#6579D9', contrastText: '#101528' }
        : { main: '#3455C8', light: '#5B78E0', dark: '#2843A8', contrastText: '#FFFFFF' },
      success: dark
        ? { main: '#63C68A', light: '#8ADCA9', dark: '#3F9E64', contrastText: '#0F1A12' }
        : { main: '#2E7D4F', light: '#4FA572', dark: '#1F5C38', contrastText: '#FFFFFF' },
      warning: dark
        ? { main: '#E5A93D', light: '#F2C56E', dark: '#B9831F', contrastText: '#1D1505' }
        : { main: '#A15C00', light: '#C87A12', dark: '#7C4600', contrastText: '#FFF9F2' },
      error: dark
        ? { main: '#F0705F', light: '#FF9A8A', dark: '#C94A3B', contrastText: '#1D0806' }
        : { main: '#C62828', light: '#E04B4B', dark: '#9B1C1C', contrastText: '#FFFFFF' },
      info: dark
        ? { main: '#54BFC7', light: '#82D9E0', dark: '#2E9099', contrastText: '#06191B' }
        : { main: '#17707A', light: '#2F9BA8', dark: '#10545C', contrastText: '#FFFFFF' },
      background: { default: canvas, paper },
      divider: dark ? '#2E2F25' : '#DCD7C9',
      text: {
        primary: ink,
        secondary,
        disabled: dark ? '#6F6D60' : '#A3A092',
      },
      action: {
        hover: dark ? 'rgba(236,233,221,0.055)' : 'rgba(23,25,19,0.045)',
        selected: dark ? 'rgba(255,107,53,0.14)' : 'rgba(201,59,14,0.08)',
        disabled: dark ? 'rgba(236,233,221,0.3)' : 'rgba(23,25,19,0.28)',
        disabledBackground: dark ? 'rgba(236,233,221,0.07)' : 'rgba(23,25,19,0.06)',
      },
    },
    shape: { borderRadius: 4 },
    typography: {
      fontFamily: BODY_FONT,
      fontSize: 14,
      htmlFontSize: 16,
      h1: {
        fontFamily: DISPLAY_FONT,
        fontWeight: 700,
        fontSize: 46,
        letterSpacing: '-0.035em',
        lineHeight: 1.08,
      },
      h2: {
        fontFamily: DISPLAY_FONT,
        fontWeight: 700,
        fontSize: 38,
        letterSpacing: '-0.032em',
        lineHeight: 1.12,
      },
      h3: {
        fontFamily: DISPLAY_FONT,
        fontWeight: 700,
        fontSize: 32,
        letterSpacing: '-0.028em',
        lineHeight: 1.15,
      },
      h4: {
        fontFamily: DISPLAY_FONT,
        fontWeight: 700,
        fontSize: 28,
        letterSpacing: '-0.025em',
        lineHeight: 1.18,
      },
      h5: {
        fontFamily: DISPLAY_FONT,
        fontWeight: 700,
        fontSize: 24,
        letterSpacing: '-0.022em',
        lineHeight: 1.22,
      },
      h6: {
        fontFamily: DISPLAY_FONT,
        fontWeight: 700,
        fontSize: 18,
        letterSpacing: '-0.012em',
        lineHeight: 1.35,
      },
      subtitle1: { fontWeight: 600, fontSize: 15, lineHeight: 1.5 },
      subtitle2: { fontWeight: 600, fontSize: 13, lineHeight: 1.5 },
      body1: { fontSize: 14, lineHeight: 1.68 },
      body2: { fontSize: 13.5, lineHeight: 1.65 },
      caption: { fontSize: 12, lineHeight: 1.5 },
      overline: {
        fontSize: 11.5,
        fontWeight: 600,
        letterSpacing: '0.06em',
        lineHeight: 1.6,
        textTransform: 'none',
      },
      button: { textTransform: 'none', fontWeight: 600, letterSpacing: '0.01em' },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: (t) => ({
          body: {
            colorScheme: t.palette.mode,
            backgroundColor: t.palette.background.default,
            WebkitFontSmoothing: 'antialiased',
            scrollbarColor: `${alpha(t.palette.text.secondary, 0.38)} ${t.palette.background.default}`,
            '&::-webkit-scrollbar, & *::-webkit-scrollbar': { width: 10, height: 10 },
            '&::-webkit-scrollbar-thumb, & *::-webkit-scrollbar-thumb': {
              backgroundColor: alpha(t.palette.text.secondary, 0.3),
              borderRadius: 0,
              border: '3px solid transparent',
              backgroundClip: 'padding-box',
            },
            '&::-webkit-scrollbar-thumb:hover, & *::-webkit-scrollbar-thumb:hover': {
              backgroundColor: alpha(t.palette.text.secondary, 0.48),
            },
            '&::-webkit-scrollbar-track, & *::-webkit-scrollbar-track': {
              backgroundColor: 'transparent',
            },
            '&:focus-visible, & *:focus-visible': {
              outline: `2px solid ${t.palette.primary.main}`,
              outlineOffset: 2,
            },
            '::selection': { backgroundColor: alpha(SIGNAL, 0.26) },
            '@keyframes fuxSpin': {
              from: { transform: 'rotate(0deg)' },
              to: { transform: 'rotate(360deg)' },
            },
            '@keyframes fuxPulse': {
              '0%, 100%': { opacity: 1 },
              '50%': { opacity: 0.28 },
            },
            '@keyframes fuxSignal': {
              '0%': { boxShadow: `0 0 0 0 ${alpha(t.palette.primary.main, 0.28)}` },
              '70%': { boxShadow: `0 0 0 5px ${alpha(t.palette.primary.main, 0)}` },
              '100%': { boxShadow: `0 0 0 0 ${alpha(t.palette.primary.main, 0)}` },
            },
            '@keyframes fuxNodePulse': {
              '0%, 100%': {
                boxShadow: `0 0 0 0 ${alpha(t.palette.primary.main, 0.06)}, 0 2px 8px ${alpha(t.palette.primary.main, 0.08)}`,
              },
              '50%': {
                boxShadow: `0 0 0 4px ${alpha(t.palette.primary.main, 0.13)}, 0 8px 24px ${alpha(t.palette.primary.main, 0.18)}`,
              },
            },
            '@keyframes fuxDash': {
              from: { strokeDashoffset: 24 },
              to: { strokeDashoffset: 0 },
            },
            '@keyframes fuxFlow': {
              from: { strokeDashoffset: 120 },
              to: { strokeDashoffset: 0 },
            },
            '@keyframes fuxTrace': {
              from: { transform: 'scaleX(0)' },
              to: { transform: 'scaleX(1)' },
            },
            '@media (prefers-reduced-motion: reduce)': {
              '*, *::before, *::after': {
                animationDuration: '0.01ms !important',
                animationIterationCount: '1 !important',
                transitionDuration: '0.01ms !important',
                scrollBehavior: 'auto !important',
              },
            },
          },
        }),
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: ({ theme }) => ({
            backgroundImage: 'none',
            borderColor: theme.palette.divider,
          }),
        },
      },
      MuiCard: {
        styleOverrides: {
          root: ({ theme }) => ({
            border: `1px solid ${theme.palette.divider}`,
            borderRadius: 4,
            backgroundImage: 'none',
            boxShadow: 'none',
          }),
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 3,
            minHeight: 38,
            paddingInline: 15,
            fontSize: 13.5,
            boxShadow: 'none',
            transition: 'background-color .15s, border-color .15s, color .15s',
            '&:hover': { boxShadow: 'none' },
            '&.Mui-focusVisible': {
              outline: `2px solid ${theme.palette.primary.main}`,
              outlineOffset: 2,
            },
          }),
          sizeSmall: { minHeight: 31, paddingInline: 11, fontSize: 12.5 },
          sizeLarge: { minHeight: 44, paddingInline: 20, fontSize: 14 },
          containedPrimary: ({ theme }) => ({
            '&:hover': { backgroundColor: theme.palette.primary.dark },
          }),
          outlined: ({ theme }) => ({
            borderColor: theme.palette.divider,
            backgroundColor: theme.palette.background.paper,
            '&:hover': {
              borderColor: alpha(theme.palette.text.primary, 0.55),
              backgroundColor: theme.palette.background.paper,
            },
          }),
          text: ({ theme }) => ({
            color: theme.palette.text.secondary,
            '&:hover': { color: theme.palette.text.primary },
          }),
          textPrimary: ({ theme }) => ({ color: theme.palette.primary.main }),
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 3,
            color: theme.palette.text.secondary,
            '&:hover': {
              backgroundColor: theme.palette.action.hover,
              color: theme.palette.text.primary,
            },
          }),
          sizeSmall: { padding: 5 },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: 2,
            fontWeight: 600,
            fontSize: 11.5,
            letterSpacing: '0.01em',
            '& .MuiChip-icon': { color: 'inherit', marginLeft: 6, marginRight: -3 },
          },
          sizeSmall: { height: 22, '& .MuiChip-label': { paddingInline: 7 } },
          outlined: ({ theme }) => ({
            border: `1px solid ${theme.palette.divider}`,
            backgroundColor: 'transparent',
            color: theme.palette.text.secondary,
            '&.MuiChip-colorPrimary': {
              borderColor: alpha(theme.palette.primary.main, 0.45),
              color: theme.palette.primary.main,
            },
            '&.MuiChip-colorSuccess': {
              borderColor: alpha(theme.palette.success.main, 0.4),
              color: theme.palette.success.main,
            },
            '&.MuiChip-colorWarning': {
              borderColor: alpha(theme.palette.warning.main, 0.45),
              color: theme.palette.warning.main,
            },
            '&.MuiChip-colorError': {
              borderColor: alpha(theme.palette.error.main, 0.4),
              color: theme.palette.error.main,
            },
            '&.MuiChip-colorSecondary': {
              borderColor: alpha(theme.palette.secondary.main, 0.4),
              color: theme.palette.secondary.main,
            },
          }),
          filled: ({ theme }) => ({
            '&.MuiChip-colorDefault': {
              backgroundColor: theme.palette.action.hover,
              color: theme.palette.text.secondary,
            },
            '&.MuiChip-colorPrimary': {
              backgroundColor: alpha(theme.palette.primary.main, 0.12),
              color: theme.palette.primary.main,
            },
            '&.MuiChip-colorSecondary': {
              backgroundColor: alpha(theme.palette.secondary.main, 0.12),
              color: theme.palette.secondary.main,
            },
            '&.MuiChip-colorSuccess': {
              backgroundColor: alpha(theme.palette.success.main, 0.12),
              color: theme.palette.success.main,
            },
            '&.MuiChip-colorWarning': {
              backgroundColor: alpha(theme.palette.warning.main, 0.13),
              color: theme.palette.warning.main,
            },
            '&.MuiChip-colorError': {
              backgroundColor: alpha(theme.palette.error.main, 0.12),
              color: theme.palette.error.main,
            },
            '&.MuiChip-colorInfo': {
              backgroundColor: alpha(theme.palette.info.main, 0.12),
              color: theme.palette.info.main,
            },
          }),
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: ({ theme }) => ({
            borderRadius: 6,
            border: `1px solid ${theme.palette.divider}`,
            backgroundImage: 'none',
            boxShadow: '0 24px 70px rgba(10,11,8,0.28)',
          }),
        },
      },
      MuiDialogTitle: {
        styleOverrides: { root: { fontWeight: 700, fontSize: 18, padding: '22px 24px 14px' } },
      },
      MuiDialogContent: { styleOverrides: { root: { paddingInline: 24 } } },
      MuiDialogActions: { styleOverrides: { root: { padding: '14px 24px 18px' } } },
      MuiMenu: {
        styleOverrides: {
          paper: ({ theme }) => ({
            borderRadius: 4,
            border: `1px solid ${theme.palette.divider}`,
            marginTop: 4,
            boxShadow: '0 14px 40px rgba(10,11,8,0.2)',
          }),
        },
      },
      MuiMenuItem: {
        styleOverrides: {
          root: { fontSize: 13.5, minHeight: 38, borderRadius: 2, marginInline: 4 },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 3,
            backgroundColor: theme.palette.background.paper,
            fontSize: 13.5,
            transition: 'border-color .15s, box-shadow .15s',
            '& .MuiOutlinedInput-notchedOutline': { borderColor: theme.palette.divider },
            '&:hover .MuiOutlinedInput-notchedOutline': {
              borderColor: alpha(theme.palette.text.primary, 0.4),
            },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: theme.palette.primary.main,
              borderWidth: 1,
            },
            '&.Mui-focused': {
              boxShadow: `0 0 0 3px ${alpha(theme.palette.primary.main, 0.12)}`,
            },
          }),
        },
      },
      MuiInputLabel: {
        styleOverrides: {
          outlined: ({ theme }) => ({
            color: theme.palette.text.secondary,
            fontSize: 13.5,
            '&.Mui-focused': { color: theme.palette.primary.main },
          }),
        },
      },
      MuiTable: {
        styleOverrides: {
          root: ({ theme }) => ({
            backgroundColor: theme.palette.background.paper,
            borderRadius: 4,
            borderCollapse: 'separate',
            overflow: 'hidden',
            border: `1px solid ${theme.palette.divider}`,
          }),
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderBottom: `1px solid ${theme.palette.divider}`,
            padding: '12px 16px',
            fontSize: 13.5,
          }),
          sizeSmall: { padding: '11px 14px' },
          head: ({ theme }) => ({
            color: theme.palette.text.secondary,
            fontWeight: 600,
            fontSize: 11.5,
            letterSpacing: '0.03em',
            backgroundColor: theme.palette.background.default,
          }),
        },
      },
      MuiTableRow: {
        styleOverrides: {
          root: ({ theme }) => ({
            '&.MuiTableRow-hover:hover': { backgroundColor: theme.palette.action.hover },
          }),
        },
      },
      MuiTabs: {
        styleOverrides: {
          indicator: { height: 2, borderRadius: 0 },
          root: ({ theme }) => ({ borderColor: theme.palette.divider }),
        },
      },
      MuiTab: {
        styleOverrides: {
          root: ({ theme }) => ({
            textTransform: 'none',
            fontWeight: 600,
            fontSize: 13,
            minHeight: 44,
            paddingInline: 14,
            color: theme.palette.text.secondary,
            '&.Mui-selected': { color: theme.palette.text.primary },
          }),
        },
      },
      MuiTooltip: {
        defaultProps: { arrow: true },
        styleOverrides: {
          tooltip: ({ theme }) => ({
            backgroundColor: theme.palette.text.primary,
            color: theme.palette.background.paper,
            fontSize: 11.5,
            fontWeight: 500,
            borderRadius: 2,
            padding: '5px 8px',
          }),
          arrow: ({ theme }) => ({ color: theme.palette.text.primary }),
        },
      },
      MuiAlert: {
        styleOverrides: {
          root: { borderRadius: 3, fontSize: 13 },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: { borderRadius: 3, margin: '1px 10px', width: 'auto' },
        },
      },
      MuiDivider: {
        styleOverrides: { root: ({ theme }) => ({ borderColor: theme.palette.divider }) },
      },
      MuiLinearProgress: {
        styleOverrides: { root: { borderRadius: 0, height: 3 } },
      },
      MuiSwitch: {
        styleOverrides: { root: { padding: 8 } },
      },
      MuiAvatar: {
        styleOverrides: { root: { borderRadius: 3 } },
      },
      MuiSkeleton: {
        styleOverrides: { root: { borderRadius: 2 } },
      },
    },
  })
}
