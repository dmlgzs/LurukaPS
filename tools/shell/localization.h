/* Native shell UI text only. Protocols, accounts, URLs and diagnostic logs
 * retain their original values; changing language requires no managed calls. */
enum { UI_LANG_ZH_CN,UI_LANG_EN_US,UI_LANG_COUNT,UI_LANG_AUTO=UI_LANG_COUNT };
static volatile LONG ui_language=UI_LANG_ZH_CN;
static volatile LONG ui_language_preference=UI_LANG_AUTO;
#define SHELL_UI_TEXTS(X) \
    X(TXT_NONE,L"",L"") \
    X(TXT_LAUNCH_TITLE,L"LurukaPS",L"LurukaPS") \
    X(TXT_RUNTIME_TITLE,L"LurukaPS · 运行设置",L"LurukaPS · Runtime Settings") \
    X(TXT_SERVER_SECTION,L"服务器重定向",L"Server Redirection") \
    X(TXT_ACCOUNT_SECTION,L"本地账号",L"Local Account") \
    X(TXT_OTHER_SECTION,L"其他设置",L"Other Settings") \
    X(TXT_ADVANCED,L"高级设置",L"Advanced Settings") \
    X(TXT_API_TOGGLE,L"启用替换",L"Enable redirect") \
    X(TXT_API_LABEL,L"API URL",L"API URL") \
    X(TXT_LOCAL_TOGGLE,L"使用本地账号（关闭 SDK）",L"Local account (no SDK)") \
    X(TXT_ACCOUNT_LABEL,L"账号",L"Account") \
    X(TXT_DATA_TOGGLE,L"游戏数据重定向",L"Redirect game data") \
    X(TXT_REGISTRY_TOGGLE,L"注册表重定向",L"Redirect registry") \
    X(TXT_FADE_TOGGLE,L"反虚化",L"Prevent character fading") \
    X(TXT_ANTI_HX_TOGGLE,L"反和谐",L"Anti-censorship") \
    X(TXT_TCP_TOGGLE,L"仅使用 TCP",L"TCP only") \
    X(TXT_CAPTURE_TOGGLE,L"抓取协议消息",L"Capture messages") \
    X(TXT_TOUCH_TOGGLE,L"启用触屏模式",L"Enable touch mode") \
    X(TXT_SERVER_SELECT_TOGGLE,L"显示启动选项／选服",L"Startup / server options") \
    X(TXT_CANCEL,L"取消",L"Cancel") \
    X(TXT_MINIMIZE,L"最小化",L"Minimize") \
    X(TXT_START,L"启动游戏",L"Start Game") \
    X(TXT_APPLY,L"保存并生效",L"Save and Apply") \
    X(TXT_FOLLOW_SYSTEM,L"跟随系统语言",L"Follow system language") \
    X(TXT_ACCOUNT_CUE,L"输入本地账号 open_id",L"Enter a local account ID") \
    X(TXT_ACCOUNT_HINT,L"同一账号对应同一份存档；关闭后使用游戏 SDK 登录",L"Use the same ID for the same save; disable for SDK login.") \
    X(TXT_RUNTIME_ACCOUNT_HINT,L"保存后用于下次本地登录，当前会话账号不会切换",L"Used at next local login; your current session stays unchanged.") \
    X(TXT_STATUS_STARTUP,L"启动后，可从任务栏打开“运行设置”。",L"After launch, open Runtime Settings from the taskbar.") \
    X(TXT_STATUS_WAITING,L"等待客户端初始化，完成后可保存设置。\n服务器地址、登录方式和存储路径为启动设置。",L"Waiting for client initialization.\nServer, login and storage options were set at launch.") \
    X(TXT_STATUS_READY,L"可修改运行设置，点击“保存并生效”应用。\n仅 TCP 用于下次连接；账号用于下次本地登录。",L"Change settings, then choose Save and Apply.\nTCP: next connection. Account: next local login.") \
    X(TXT_STATUS_UNSAVED,L"修改尚未保存。\n仅 TCP 用于下次连接；账号用于下次本地登录。",L"Changes have not been saved.\nTCP: next connection. Account: next local login.") \
    X(TXT_STATUS_SAVED,L"已保存并生效。\n仅 TCP 用于下次连接；账号用于下次本地登录。",L"Settings saved and applied.\nTCP: next connection. Account: next local login.") \
    X(TXT_STATUS_CAPTURE_ERROR,L"抓包已因错误停止，请查看客户端日志。\n点击“保存并生效”重试，或关闭抓包。",L"Capture stopped after an error; check the client log.\nChoose Save and Apply to retry, or disable capture.") \
    X(TXT_ERROR_INITIALIZING,L"客户端正在初始化，请稍候。",L"The client is initializing. Please wait.") \
    X(TXT_ERROR_SWITCH,L"开关值无效，设置未生效。",L"Invalid option value. Settings were not applied.") \
    X(TXT_ERROR_ACCOUNT,L"账号须为 1～128 个 UTF-8 字节，首尾不能有空白。",L"Account must contain 1-128 UTF-8 bytes, with no leading or trailing spaces.") \
    X(TXT_ERROR_LOCAL_DISABLED,L"当前未使用本地登录，不能修改账号。",L"The account cannot be changed while using SDK login.") \
    X(TXT_ERROR_SERVER,L"服务器地址无效，请重启后修改。",L"Invalid server URL. Restart the shell to change it.") \
    X(TXT_ERROR_CAPTURE_OPEN,L"无法打开抓包文件，设置未保存或生效。",L"Cannot open the capture file. Settings were not saved or applied.") \
    X(TXT_ERROR_SAVE,L"配置文件保存失败，设置未生效。",L"Cannot save the configuration. Settings were not applied.") \
    X(TXT_ERROR_DIRECTORY,L"无法确定游戏目录，设置未生效。",L"Cannot locate the game directory. Settings were not applied.") \
    X(TXT_ERROR_URL_INPUT,L"请输入有效的 HTTP 或 HTTPS 地址，地址中不能包含空白。",L"Enter a valid HTTP or HTTPS URL without whitespace.") \
    X(TXT_URL_TITLE,L"服务器地址",L"Server URL") \
    X(TXT_ERROR_ACCOUNT_INPUT,L"请输入本地账号：1～128 个 UTF-8 字节，首尾不要空白。",L"Enter a local account ID of 1-128 UTF-8 bytes, without leading or trailing spaces.") \
    X(TXT_ERROR_SAVE_INPUT,L"无法保存设置，请检查 INI 所在目录的写入权限。",L"Cannot save settings. Check write access to the INI folder.") \
    X(TXT_ERROR_SAVE_TITLE,L"保存失败",L"Save Failed") \
    X(TXT_ERROR_LANGUAGE_SAVE,L"语言保存失败，界面语言未更改。",L"Cannot save the language. Your previous language is still active.") \
    X(TXT_ERROR_CLIENT_DATA_MISSING,L"未找到游戏数据文件夹。请将 LurukaPS.exe 和 LurukaPS-client.ini 放在游戏安装目录，与 AzurPromilia_Data 或 AzurPromiliaJP_Data 等 AzurPromilia*_Data 文件夹同级。",L"Game data folder not found. Place LurukaPS.exe and LurukaPS-client.ini in the game installation directory, beside AzurPromilia_Data or an AzurPromilia*_Data folder such as AzurPromiliaJP_Data.") \
    X(TXT_ERROR_CLIENT_DATA_AMBIGUOUS,L"发现多个 AzurPromilia*_Data 游戏数据文件夹，无法确定使用哪个。请将外壳放入仅包含一个对应数据文件夹的游戏安装目录；候选名称见日志。",L"Multiple AzurPromilia*_Data game data folders were found. Place the shell in the game installation directory containing only the intended data folder. See the log for candidate names.") \
    X(TXT_ERROR_CLIENT_DATA_NOT_DIRECTORY,L"AzurPromilia_Data 存在，但不是文件夹。请检查游戏安装目录或修复游戏文件。",L"AzurPromilia_Data exists but is not a folder. Check the game installation directory or repair the game files.") \
    X(TXT_ERROR_CLIENT_DATA_SCAN,L"无法访问或扫描游戏数据目录。请检查下方路径是否存在，以及当前用户是否有读取权限。",L"Cannot access or scan the game data directory. Check that the path below exists and that you have read permission.") \
    X(TXT_ERROR_CLIENT_PATH_LENGTH,L"游戏数据路径过长。请将游戏移至较短的目录后重试。",L"The game data path is too long. Move the game to a shorter path and try again.") \
    X(TXT_ERROR_CLIENT_MANIFEST,L"游戏数据中的 ScriptingAssemblies.json 缺失、无法读取或格式无效。请检查下方文件路径，修复或重新解压完整客户端。",L"ScriptingAssemblies.json in the game data is missing, unreadable or invalid. Check the file path below and repair or extract the complete client again.") \
    X(TXT_ERROR_CLIENT_METADATA,L"游戏数据中的 global-metadata.dat 缺失或无法读取。请检查下方文件路径，修复或重新解压完整客户端。",L"global-metadata.dat in the game data is missing or unreadable. Check the file path below and repair or extract the complete client again.")
#define UI_TEXT_ENUM(id,zh,en) id,
typedef enum { SHELL_UI_TEXTS(UI_TEXT_ENUM) TXT_COUNT } TextId;
#undef UI_TEXT_ENUM
typedef struct { const wchar_t *zh,*en; } LocalizedText;
#define UI_TEXT_ROW(id,zh,en) {zh,en},
static const LocalizedText ui_texts[TXT_COUNT]={SHELL_UI_TEXTS(UI_TEXT_ROW)};
#undef UI_TEXT_ROW
#undef SHELL_UI_TEXTS
static int ui_language_current(void) { return (int)InterlockedCompareExchange(&ui_language,0,0); }
static int ui_language_preference_current(void) { return (int)InterlockedCompareExchange(&ui_language_preference,0,0); }
static int ui_language_valid(int language) { return (unsigned)language<UI_LANG_COUNT; }
static int ui_language_preference_valid(int language) { return ui_language_valid(language) || language==UI_LANG_AUTO; }
static const wchar_t *ui_language_name(int language) {
    return language==UI_LANG_AUTO?L"auto":language==UI_LANG_EN_US?L"en-US":L"zh-CN";
}
static int ui_language_from_id(LANGID language) {
    return PRIMARYLANGID(language)==LANG_CHINESE?UI_LANG_ZH_CN:UI_LANG_EN_US;
}
static int ui_language_detect(void) {
    LANGID language=GetUserDefaultUILanguage();
    if (!language) language=GetSystemDefaultUILanguage();
    return ui_language_from_id(language);
}
static void ui_language_apply(int preference) {
    int effective=preference==UI_LANG_AUTO?ui_language_detect():preference;
    InterlockedExchange(&ui_language,effective); InterlockedExchange(&ui_language_preference,preference);
}
static int ui_language_parse(const wchar_t *name) {
    if (!*name || !_wcsicmp(name,L"auto")) return UI_LANG_AUTO;
    if (!_wcsicmp(name,L"en-US") || !_wcsicmp(name,L"en")) return UI_LANG_EN_US;
    if (!_wcsicmp(name,L"zh-CN") || !_wcsicmp(name,L"zh")) return UI_LANG_ZH_CN;
    return -1;
}
static const wchar_t *ui_tr(TextId id) {
    if ((unsigned)id>=TXT_COUNT) return L"";
    return ui_language_current()==UI_LANG_EN_US?ui_texts[id].en:ui_texts[id].zh;
}
