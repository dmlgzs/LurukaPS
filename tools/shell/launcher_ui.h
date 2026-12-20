/* Native launch settings: embedded JPEG, GDI paint, standard keyboard-accessible
 * controls. The independent runtime dialog owns its own native message thread. */
enum { UI_API=110,UI_URL,UI_LOCAL,UI_ACCOUNT,UI_DATA,UI_REGISTRY,UI_FADE,UI_TCP,UI_ADVANCED,UI_CAPTURE,UI_TOUCH=122,UI_SERVER_SELECT,UI_ANTI_HX,
    UI_LANGUAGE_ZH=130,UI_LANGUAGE_EN,UI_LANGUAGE_SYSTEM };
enum { UI_LAUNCH,UI_RUNTIME_PREVIEW,UI_RUNTIME_BACKGROUND };
typedef struct {
    const wchar_t *config;
    double scale;
    HFONT fonts[4];
    HBRUSH white,disabled,footer;
    HBITMAP banner;
    UINT banner_width,banner_height;
    int expanded,runtime,was_ready,capture_error_seen,dialog_result;
    TextId status_id,language_error_status;
    wchar_t status[256];
} LauncherDialog;
static HANDLE runtime_window_thread,runtime_window_stop,runtime_window_started;
static PVOID volatile runtime_window;
static wchar_t runtime_window_config[32768];
enum { UI_STOP_RUNTIME=WM_APP+41,UI_REFRESH_RUNTIME };
#ifdef SHELL_SELF_TEST
enum { UI_QUERY_RUNTIME=WM_APP+43 };
#endif
static volatile LONG runtime_status_pending;
static void notify_runtime_status(void) {
    HWND window=(HWND)InterlockedCompareExchangePointer(&runtime_window,NULL,NULL);
    if (window && !InterlockedExchange(&runtime_status_pending,1)) {
        /* Keep the dirty bit if a full queue rejects the post. The message
         * loop consumes it while draining any already queued message. */
        (void)PostMessageW(window,UI_REFRESH_RUNTIME,0,0);
    }
}
#ifdef SHELL_SELF_TEST
static int account_dialog_smoke,runtime_dialog_smoke,localization_dialog_smoke;
static HANDLE runtime_window_created,runtime_smoke_continue,runtime_smoke_complete;
static int localization_dialog_test(HWND dialog,LauncherDialog *ui);
static int localization_focus_cues(HWND dialog);
#endif
static void ui_finish_dialog(HWND dialog,LauncherDialog *ui,int result) {
    if (ui->runtime==UI_RUNTIME_BACKGROUND) { ui->dialog_result=result; DestroyWindow(dialog); }
    else EndDialog(dialog,result);
}
static void ui_status(HWND dialog,LauncherDialog *ui,TextId id) {
    ui->status_id=id; wcsncpy(ui->status,ui_tr(id),255); ui->status[255]=0; InvalidateRect(dialog,NULL,FALSE);
}
static void ui_refresh_runtime_status(HWND dialog,LauncherDialog *ui) {
    int ready=InterlockedCompareExchange(&live_settings_ready,0,0)!=0;
    int failed=ready && setting_enabled(&capture_messages) && setting_enabled(&capture_failed);
    if (ready!=ui->was_ready) {
        EnableWindow(GetDlgItem(dialog,IDOK),ready); ui->was_ready=ready;
        ui_status(dialog,ui,ready?TXT_STATUS_READY:TXT_STATUS_WAITING);
    }
    if (failed && !ui->capture_error_seen) ui_status(dialog,ui,TXT_STATUS_CAPTURE_ERROR);
    ui->capture_error_seen=failed;
}
/* Retain normal focus/activation; only change whether Windows exposes cues. */
static LRESULT CALLBACK ui_input_subclass(HWND control,UINT message,WPARAM wparam,LPARAM lparam,UINT_PTR id,DWORD_PTR reference) {
    HWND dialog=(HWND)reference;
    if (message==WM_LBUTTONDOWN || message==WM_RBUTTONDOWN || message==WM_MBUTTONDOWN)
        SendMessageW(dialog,WM_CHANGEUISTATE,MAKEWPARAM(UIS_SET,UISF_HIDEFOCUS),0);
    if (message==WM_GETDLGCODE && lparam) {
        const MSG *input=(const MSG *)lparam;
        if (input->message==WM_KEYDOWN && input->wParam==VK_TAB)
            SendMessageW(dialog,WM_CHANGEUISTATE,MAKEWPARAM(UIS_CLEAR,UISF_HIDEFOCUS),0);
    }
    if (message==WM_NCDESTROY) RemoveWindowSubclass(control,ui_input_subclass,id);
    return DefSubclassProc(control,message,wparam,lparam);
}
static int ui_px(LauncherDialog *ui,int value) { return (int)(value*ui->scale+0.5); }
typedef UINT (WINAPI *UiWindowDpiFn)(HWND);
typedef UINT (WINAPI *UiSystemDpiFn)(void);
static UINT ui_resolve_dpi(HWND dialog,UiWindowDpiFn window_dpi,UiSystemDpiFn system_dpi,int wine,const char **source) {
    UINT dpi; HDC dc; int device_dpi;
    /* Wine can expose a monitor DPI of 96 despite a larger winecfg DPI. Use
     * that prefix's system setting for shell UI only; keep Windows per-monitor. */
    if (wine && system_dpi && (dpi=system_dpi())!=0) { *source="wine-system"; return dpi; }
    if (window_dpi && (dpi=window_dpi(dialog))!=0) { *source="window"; return dpi; }
    if (system_dpi && (dpi=system_dpi())!=0) { *source="system"; return dpi; }
    dc=GetDC(dialog);
    if (dc) {
        device_dpi=GetDeviceCaps(dc,LOGPIXELSY); ReleaseDC(dialog,dc);
        if (device_dpi>0) { *source="device"; return (UINT)device_dpi; }
    }
    *source="default"; return 96;
}
static UINT ui_window_dpi(HWND dialog,const char **source) {
    UiWindowDpiFn window_dpi=NULL; UiSystemDpiFn system_dpi=NULL;
    HMODULE user=GetModuleHandleW(L"user32.dll"); FARPROC proc;
    int wine=GetProcAddress(GetModuleHandleW(L"ntdll.dll"),"wine_get_version")!=NULL;
    proc=GetProcAddress(user,"GetDpiForWindow"); memcpy(&window_dpi,&proc,sizeof(window_dpi));
    proc=GetProcAddress(user,"GetDpiForSystem"); memcpy(&system_dpi,&proc,sizeof(system_dpi));
    return ui_resolve_dpi(dialog,window_dpi,system_dpi,wine,source);
}
static HBITMAP ui_load_banner(UINT *width,UINT *height) {
    IWICImagingFactory *factory=NULL; IWICStream *stream=NULL;
    IWICBitmapDecoder *decoder=NULL; IWICBitmapFrameDecode *frame=NULL; IWICFormatConverter *converter=NULL;
    HRSRC resource=FindResourceW(NULL,MAKEINTRESOURCEW(2),RT_RCDATA);
    HBITMAP bitmap=NULL; BITMAPINFO info={0}; void *pixels=NULL;
    HRESULT initialized=CoInitializeEx(NULL,COINIT_APARTMENTTHREADED);
    if (!resource || FAILED(CoCreateInstance(&CLSID_WICImagingFactory,NULL,CLSCTX_INPROC_SERVER,&IID_IWICImagingFactory,(void **)&factory))) goto done;
    if (FAILED(IWICImagingFactory_CreateStream(factory,&stream)) ||
        FAILED(IWICStream_InitializeFromMemory(stream,LockResource(LoadResource(NULL,resource)),SizeofResource(NULL,resource))) ||
        FAILED(IWICImagingFactory_CreateDecoderFromStream(factory,(IStream *)stream,NULL,WICDecodeMetadataCacheOnLoad,&decoder)) ||
        FAILED(IWICBitmapDecoder_GetFrame(decoder,0,&frame)) ||
        FAILED(IWICBitmapFrameDecode_GetSize(frame,width,height)) || !*width || !*height || *width>4096 || *height>4096 ||
        FAILED(IWICImagingFactory_CreateFormatConverter(factory,&converter)) ||
        FAILED(IWICFormatConverter_Initialize(converter,(IWICBitmapSource *)frame,&GUID_WICPixelFormat32bppBGRA,WICBitmapDitherTypeNone,NULL,0,WICBitmapPaletteTypeCustom))) goto done;
    info.bmiHeader.biSize=sizeof(info.bmiHeader); info.bmiHeader.biWidth=(LONG)*width; info.bmiHeader.biHeight=-(LONG)*height;
    info.bmiHeader.biPlanes=1; info.bmiHeader.biBitCount=32; info.bmiHeader.biCompression=BI_RGB;
    bitmap=CreateDIBSection(NULL,&info,DIB_RGB_COLORS,&pixels,NULL,0);
    if (bitmap && FAILED(IWICFormatConverter_CopyPixels(converter,NULL,*width*4,*width**height*4,pixels))) {
        DeleteObject(bitmap); bitmap=NULL;
    }
done:
    if (converter) IWICFormatConverter_Release(converter);
    if (frame) IWICBitmapFrameDecode_Release(frame);
    if (decoder) IWICBitmapDecoder_Release(decoder);
    if (stream) IWICStream_Release(stream);
    if (factory) IWICImagingFactory_Release(factory);
    if (SUCCEEDED(initialized)) CoUninitialize();
    return bitmap;
}
static void ui_round(HDC dc,LauncherDialog *ui,int x,int y,int width,int height,COLORREF fill,COLORREF border,int radius) {
    HBRUSH brush=CreateSolidBrush(fill); HPEN pen=CreatePen(PS_SOLID,1,border);
    HGDIOBJ old_brush=SelectObject(dc,brush),old_pen=SelectObject(dc,pen);
    RoundRect(dc,ui_px(ui,x),ui_px(ui,y),ui_px(ui,x+width),ui_px(ui,y+height),ui_px(ui,radius),ui_px(ui,radius));
    SelectObject(dc,old_pen); SelectObject(dc,old_brush); DeleteObject(pen); DeleteObject(brush);
}
static void ui_text(HDC dc,LauncherDialog *ui,const wchar_t *text,int x,int y,int width,int height,int font,COLORREF color,UINT flags) {
    RECT rect={ui_px(ui,x),ui_px(ui,y),ui_px(ui,x+width),ui_px(ui,y+height)};
    HGDIOBJ previous=SelectObject(dc,ui->fonts[font]);
    SetBkMode(dc,TRANSPARENT); SetTextColor(dc,color); DrawTextW(dc,text,-1,&rect,flags|DT_SINGLELINE|DT_VCENTER);
    SelectObject(dc,previous);
}
static void ui_paint(HWND dialog,LauncherDialog *ui) {
    PAINTSTRUCT paint; RECT client; HDC screen=BeginPaint(dialog,&paint),dc=CreateCompatibleDC(screen);
    HBITMAP back; HGDIOBJ previous; TRIVERTEX colors[2]; GRADIENT_RECT gradient={0,1};
    GetClientRect(dialog,&client); back=CreateCompatibleBitmap(screen,client.right,client.bottom); previous=SelectObject(dc,back);
    colors[0]=(TRIVERTEX){0,ui_px(ui,230),233<<8,242<<8,248<<8,0};
    colors[1]=(TRIVERTEX){client.right,client.bottom,224<<8,232<<8,245<<8,0};
    GradientFill(dc,colors,2,&gradient,1,GRADIENT_FILL_RECT_V);
    if (ui->banner) {
        HDC image=CreateCompatibleDC(dc); HGDIOBJ old=SelectObject(image,ui->banner);
        SetStretchBltMode(dc,HALFTONE); SetBrushOrgEx(dc,0,0,NULL);
        StretchBlt(dc,0,0,client.right,ui_px(ui,230),image,0,0,(int)ui->banner_width,(int)ui->banner_height,SRCCOPY);
        SelectObject(image,old); DeleteDC(image);
    }
    ui_round(dc,ui,24,236,712,84,RGB(255,255,255),RGB(221,231,238),16);
    ui_round(dc,ui,24,330,712,104,RGB(255,255,255),RGB(221,231,238),16);
    ui_round(dc,ui,24,444,712,84,RGB(255,255,255),RGB(221,231,238),16);
    ui_round(dc,ui,24,538,712,ui->expanded?76:48,RGB(255,255,255),RGB(221,231,238),16);
    ui_round(dc,ui,36,252,3,17,RGB(83,155,180),RGB(83,155,180),3);
    ui_round(dc,ui,36,346,3,17,RGB(83,155,180),RGB(83,155,180),3);
    ui_round(dc,ui,36,460,3,17,RGB(83,155,180),RGB(83,155,180),3);
    ui_round(dc,ui,36,554,3,17,RGB(83,155,180),RGB(83,155,180),3);
    ui_text(dc,ui,ui_tr(TXT_SERVER_SECTION),48,246,270,28,2,RGB(38,62,82),DT_LEFT);
    ui_text(dc,ui,ui_tr(TXT_ACCOUNT_SECTION),48,340,240,28,2,RGB(38,62,82),DT_LEFT);
    ui_text(dc,ui,ui_tr(TXT_OTHER_SECTION),48,454,240,28,2,RGB(38,62,82),DT_LEFT);
    ui_text(dc,ui,ui_tr(ui->runtime?TXT_RUNTIME_ACCOUNT_HINT:TXT_ACCOUNT_HINT),144,407,562,18,3,RGB(117,132,149),DT_LEFT);
    {
        int enabled=IsWindowEnabled(GetDlgItem(dialog,UI_URL)); COLORREF fill=enabled?RGB(255,255,255):RGB(242,245,248);
        ui_round(dc,ui,144,278,568,30,fill,RGB(207,221,231),10);
        enabled=IsWindowEnabled(GetDlgItem(dialog,UI_ACCOUNT)); fill=enabled?RGB(255,255,255):RGB(242,245,248);
        ui_round(dc,ui,144,375,568,30,fill,RGB(207,221,231),10);
    }
    {
        RECT footer={0,ui_px(ui,620),client.right,client.bottom};
        FillRect(dc,&footer,ui->footer);
        ui_text(dc,ui,L"/",388,633,12,34,1,RGB(151,164,177),DT_CENTER);
        if (ui->status[0]) {
            RECT status={ui_px(ui,24),0,ui_px(ui,326),0},measured=status,button;
            HGDIOBJ font=SelectObject(dc,ui->fonts[3]);
            SetBkMode(dc,TRANSPARENT); SetTextColor(dc,RGB(65,91,112));
            DrawTextW(dc,ui->status,-1,&measured,DT_LEFT|DT_WORDBREAK|DT_CALCRECT);
            GetWindowRect(GetDlgItem(dialog,IDOK),&button);
            MapWindowPoints(NULL,dialog,(POINT *)&button,2);
            status.top=button.top+((button.bottom-button.top)-(measured.bottom-measured.top))/2;
            status.bottom=status.top+measured.bottom-measured.top;
            DrawTextW(dc,ui->status,-1,&status,DT_LEFT|DT_WORDBREAK);
            SelectObject(dc,font);
        }
    }
    BitBlt(screen,0,0,client.right,client.bottom,dc,0,0,SRCCOPY);
    SelectObject(dc,previous); DeleteObject(back); DeleteDC(dc); EndPaint(dialog,&paint);
}
typedef struct { int id; const wchar_t *klass; TextId text; DWORD style; int x,y,w,h,font; } LauncherControl;
static const LauncherControl launcher_controls[]={
    {UI_LANGUAGE_ZH,L"BUTTON",TXT_NONE,BS_OWNERDRAW,342,633,46,34,1},
    {UI_LANGUAGE_EN,L"BUTTON",TXT_NONE,BS_OWNERDRAW,400,633,74,34,1},
    {UI_API,L"BUTTON",TXT_API_TOGGLE,BS_AUTOCHECKBOX,510,248,212,24,1},
    {120,L"STATIC",TXT_API_LABEL,0,42,282,90,24,0},
    {UI_URL,L"EDIT",TXT_NONE,ES_AUTOHSCROLL,154,283,548,22,0},
    {UI_LOCAL,L"BUTTON",TXT_LOCAL_TOGGLE,BS_AUTOCHECKBOX,510,342,212,24,1},
    {121,L"STATIC",TXT_ACCOUNT_LABEL,0,42,379,90,24,0},
    {UI_ACCOUNT,L"EDIT",TXT_NONE,ES_AUTOHSCROLL,154,380,548,22,0},
    {UI_DATA,L"BUTTON",TXT_DATA_TOGGLE,BS_AUTOCHECKBOX,42,487,168,24,1},
    {UI_REGISTRY,L"BUTTON",TXT_REGISTRY_TOGGLE,BS_AUTOCHECKBOX,212,487,168,24,1},
    {UI_FADE,L"BUTTON",TXT_FADE_TOGGLE,BS_AUTOCHECKBOX,382,487,168,24,1},
    {UI_ANTI_HX,L"BUTTON",TXT_ANTI_HX_TOGGLE,BS_AUTOCHECKBOX,552,487,170,24,1},
    {UI_ADVANCED,L"BUTTON",TXT_ADVANCED,BS_OWNERDRAW,48,548,668,28,2},
    {UI_TCP,L"BUTTON",TXT_TCP_TOGGLE,BS_AUTOCHECKBOX,42,582,168,24,1},
    {UI_CAPTURE,L"BUTTON",TXT_CAPTURE_TOGGLE,BS_AUTOCHECKBOX,212,582,168,24,1},
    {UI_TOUCH,L"BUTTON",TXT_TOUCH_TOGGLE,BS_AUTOCHECKBOX,382,582,168,24,1},
    {UI_SERVER_SELECT,L"BUTTON",TXT_SERVER_SELECT_TOGGLE,BS_AUTOCHECKBOX,552,582,170,24,1},
    {IDCANCEL,L"BUTTON",TXT_CANCEL,BS_OWNERDRAW,490,633,100,34,0},
    {IDOK,L"BUTTON",TXT_START,BS_OWNERDRAW,604,633,132,34,0}
};
static void ui_layout(HWND dialog,LauncherDialog *ui) {
    MONITORINFO monitor={0}; RECT rect,client; const char *dpi_source;
    UINT dpi=ui_window_dpi(dialog,&dpi_source); size_t i; static const int sizes[]={14,12,16,11};
    monitor.cbSize=sizeof(monitor);
    if (!GetMonitorInfoW(MonitorFromWindow(dialog,MONITOR_DEFAULTTONEAREST),&monitor) ||
        monitor.rcWork.right<=monitor.rcWork.left || monitor.rcWork.bottom<=monitor.rcWork.top) {
        if (!SystemParametersInfoW(SPI_GETWORKAREA,0,&monitor.rcWork,0) ||
            monitor.rcWork.right<=monitor.rcWork.left || monitor.rcWork.bottom<=monitor.rcWork.top)
            monitor.rcWork=(RECT){0,0,1024,768};
    }
    ui->scale=dpi/96.0;
    if (800*ui->scale>monitor.rcWork.right-monitor.rcWork.left) ui->scale=(monitor.rcWork.right-monitor.rcWork.left)/800.0;
    if (740*ui->scale>monitor.rcWork.bottom-monitor.rcWork.top) ui->scale=(monitor.rcWork.bottom-monitor.rcWork.top)/740.0;
    for (i=0;i<4;++i) {
        if (ui->fonts[i]) DeleteObject(ui->fonts[i]);
        ui->fonts[i]=CreateFontW(-ui_px(ui,sizes[i]),0,0,0,i==2?FW_SEMIBOLD:FW_NORMAL,FALSE,FALSE,FALSE,
            DEFAULT_CHARSET,OUT_DEFAULT_PRECIS,CLIP_DEFAULT_PRECIS,CLEARTYPE_QUALITY,DEFAULT_PITCH,L"Microsoft YaHei UI");
    }
    rect=(RECT){0,0,ui_px(ui,760),ui_px(ui,680)};
    AdjustWindowRectEx(&rect,(DWORD)GetWindowLongPtrW(dialog,GWL_STYLE),FALSE,(DWORD)GetWindowLongPtrW(dialog,GWL_EXSTYLE));
    SetWindowPos(dialog,NULL,monitor.rcWork.left+(monitor.rcWork.right-monitor.rcWork.left-(rect.right-rect.left))/2,
        monitor.rcWork.top+(monitor.rcWork.bottom-monitor.rcWork.top-(rect.bottom-rect.top))/2,
        rect.right-rect.left,rect.bottom-rect.top,SWP_NOZORDER|SWP_NOACTIVATE|(ui->runtime?0:SWP_SHOWWINDOW));
    for (i=0;i<sizeof(launcher_controls)/sizeof(launcher_controls[0]);++i) {
        const LauncherControl *c=&launcher_controls[i]; HWND control=GetDlgItem(dialog,c->id);
        MoveWindow(control,ui_px(ui,c->x),ui_px(ui,c->y),ui_px(ui,c->w),ui_px(ui,c->h),TRUE);
        SendMessageW(control,WM_SETFONT,(WPARAM)ui->fonts[c->font],TRUE);
    }
    GetClientRect(dialog,&client);
    log_line("UI layout (%s): dpi=%u source=%s work=%ldx%ld scale=%.3f client=%ldx%ld window=%ldx%ld",
        ui->runtime?"runtime":"launch",dpi,dpi_source,
        (long)(monitor.rcWork.right-monitor.rcWork.left),(long)(monitor.rcWork.bottom-monitor.rcWork.top),ui->scale,
        (long)(client.right-client.left),(long)(client.bottom-client.top),
        (long)(rect.right-rect.left),(long)(rect.bottom-rect.top));
    InvalidateRect(dialog,NULL,FALSE);
}
static int ui_checked(HWND dialog,int id) { return IsDlgButtonChecked(dialog,id)==BST_CHECKED; }
static void ui_enable_fields(HWND dialog) {
    LauncherDialog *ui=(LauncherDialog *)GetWindowLongPtrW(dialog,DWLP_USER);
    EnableWindow(GetDlgItem(dialog,UI_URL),(!ui || !ui->runtime) && ui_checked(dialog,UI_API));
    EnableWindow(GetDlgItem(dialog,UI_ACCOUNT),ui_checked(dialog,UI_LOCAL));
    InvalidateRect(dialog,NULL,FALSE);
}
static void ui_refresh_language(HWND dialog,LauncherDialog *ui) {
    size_t i;
    for (i=0;i<sizeof(launcher_controls)/sizeof(launcher_controls[0]);++i) {
        const LauncherControl *control=launcher_controls+i;
        if (control->text!=TXT_NONE) SetDlgItemTextW(dialog,control->id,ui_tr(control->text));
    }
    SetWindowTextW(dialog,ui_tr(ui->runtime?TXT_RUNTIME_TITLE:TXT_LAUNCH_TITLE));
    SetDlgItemTextW(dialog,IDOK,ui_tr(ui->runtime?TXT_APPLY:TXT_START));
    SetDlgItemTextW(dialog,IDCANCEL,ui_tr(ui->runtime?TXT_MINIMIZE:TXT_CANCEL));
    SendDlgItemMessageW(dialog,UI_ACCOUNT,EM_SETCUEBANNER,0,(LPARAM)ui_tr(TXT_ACCOUNT_CUE));
    ui_status(dialog,ui,ui->status_id);
    RedrawWindow(dialog,NULL,NULL,RDW_INVALIDATE|RDW_ALLCHILDREN);
}
static INT_PTR CALLBACK launcher_dialog_proc(HWND dialog,UINT message,WPARAM wparam,LPARAM lparam) {
    LauncherDialog *ui=(LauncherDialog *)GetWindowLongPtrW(dialog,DWLP_USER);
    if (message==WM_INITDIALOG) {
        size_t i; ui=(LauncherDialog *)lparam; SetWindowLongPtrW(dialog,DWLP_USER,(LONG_PTR)ui);
        ui->white=CreateSolidBrush(RGB(255,255,255)); ui->disabled=CreateSolidBrush(RGB(242,245,248));
        ui->footer=CreateSolidBrush(RGB(241,246,250));
        ui->banner=ui_load_banner(&ui->banner_width,&ui->banner_height);
        if (!ui->banner) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
        for (i=0;i<sizeof(launcher_controls)/sizeof(launcher_controls[0]);++i) {
            const LauncherControl *c=&launcher_controls[i]; HWND control=CreateWindowExW(0,c->klass,ui_tr(c->text),
                WS_CHILD|WS_VISIBLE|(wcscmp(c->klass,L"STATIC")?WS_TABSTOP:0)|c->style,
                0,0,1,1,dialog,(HMENU)(INT_PTR)c->id,GetModuleHandleW(NULL),NULL);
            if (!control) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
            if (wcscmp(c->klass,L"STATIC") && !SetWindowSubclass(control,ui_input_subclass,1,(DWORD_PTR)dialog)) {
                ui_finish_dialog(dialog,ui,-1); return TRUE;
            }
            if (!wcscmp(c->klass,L"BUTTON")) SetWindowTheme(control,L"Explorer",NULL);
        }
        SendMessageW(dialog,WM_CHANGEUISTATE,MAKEWPARAM(UIS_SET,UISF_HIDEFOCUS),0);
        SetDlgItemTextW(dialog,UI_LANGUAGE_ZH,L"中文");
        SetDlgItemTextW(dialog,UI_LANGUAGE_EN,L"English");
        ui_refresh_language(dialog,ui);
        CheckDlgButton(dialog,UI_API,redirect_api?BST_CHECKED:BST_UNCHECKED);
        CheckDlgButton(dialog,UI_LOCAL,local_account?BST_CHECKED:BST_UNCHECKED);
        CheckDlgButton(dialog,UI_DATA,redirect_appdata?BST_CHECKED:BST_UNCHECKED);
        CheckDlgButton(dialog,UI_REGISTRY,redirect_registry?BST_CHECKED:BST_UNCHECKED);
        CheckDlgButton(dialog,UI_FADE,camera_fade?BST_CHECKED:BST_UNCHECKED);
        CheckDlgButton(dialog,UI_TCP,tcp_only?BST_CHECKED:BST_UNCHECKED);
        CheckDlgButton(dialog,UI_CAPTURE,capture_messages?BST_CHECKED:BST_UNCHECKED);
        CheckDlgButton(dialog,UI_TOUCH,touch_mode?BST_CHECKED:BST_UNCHECKED);
        CheckDlgButton(dialog,UI_SERVER_SELECT,show_debug_server_select?BST_CHECKED:BST_UNCHECKED);
        CheckDlgButton(dialog,UI_ANTI_HX,anti_hx?BST_CHECKED:BST_UNCHECKED);
        SetDlgItemTextW(dialog,UI_URL,api_url); SetDlgItemTextW(dialog,UI_ACCOUNT,selected_open_id);
        SendDlgItemMessageW(dialog,UI_URL,EM_SETLIMITTEXT,1023,0);
        SendDlgItemMessageW(dialog,UI_ACCOUNT,EM_SETLIMITTEXT,128,0);
        SendDlgItemMessageW(dialog,UI_URL,EM_SETCUEBANNER,0,(LPARAM)L"http://127.0.0.1:20001");
        SendMessageW(dialog,WM_SETICON,ICON_BIG,(LPARAM)LoadImageW(GetModuleHandleW(NULL),MAKEINTRESOURCEW(SHELL_ICON_RESOURCE),IMAGE_ICON,0,0,LR_DEFAULTSIZE|LR_SHARED));
        SendMessageW(dialog,WM_SETICON,ICON_SMALL,(LPARAM)LoadImageW(GetModuleHandleW(NULL),MAKEINTRESOURCEW(SHELL_ICON_RESOURCE),IMAGE_ICON,GetSystemMetrics(SM_CXSMICON),GetSystemMetrics(SM_CYSMICON),LR_SHARED));
        if (ui->runtime) {
            ui->expanded=1;
            EnableWindow(GetDlgItem(dialog,UI_LOCAL),FALSE); EnableWindow(GetDlgItem(dialog,UI_DATA),FALSE);
            EnableWindow(GetDlgItem(dialog,UI_REGISTRY),FALSE); EnableWindow(GetDlgItem(dialog,IDOK),FALSE);
            EnableWindow(GetDlgItem(dialog,UI_TOUCH),FALSE);
            EnableWindow(GetDlgItem(dialog,UI_SERVER_SELECT),FALSE);
            EnableWindow(GetDlgItem(dialog,UI_ANTI_HX),FALSE);
            ui_status(dialog,ui,TXT_STATUS_WAITING);
            ui_refresh_runtime_status(dialog,ui);
        } else ui_status(dialog,ui,TXT_STATUS_STARTUP);
        ui_layout(dialog,ui); ui_enable_fields(dialog); ShowWindow(GetDlgItem(dialog,UI_TCP),ui->runtime?SW_SHOW:SW_HIDE);
        ShowWindow(GetDlgItem(dialog,UI_CAPTURE),ui->runtime?SW_SHOW:SW_HIDE);
        ShowWindow(GetDlgItem(dialog,UI_TOUCH),ui->runtime?SW_SHOW:SW_HIDE);
        ShowWindow(GetDlgItem(dialog,UI_SERVER_SELECT),ui->runtime?SW_SHOW:SW_HIDE);
        SendMessageW(dialog,DM_SETDEFID,IDOK,0);
        if (!ui->runtime) SetFocus(GetDlgItem(dialog,UI_URL));
#ifdef SHELL_SELF_TEST
        if (account_dialog_smoke && !ui->runtime) { SetDlgItemTextW(dialog,UI_ACCOUNT,L"ui-smoke-account"); SetTimer(dialog,1,250,NULL); }
        if (runtime_dialog_smoke && ui->runtime) SetTimer(dialog,1,350,NULL);
        if (localization_dialog_smoke) SetTimer(dialog,3,300,NULL);
#endif
        return FALSE;
    }
    if (!ui) return FALSE;
#ifdef SHELL_SELF_TEST
    if (message==UI_QUERY_RUNTIME) { SetWindowLongPtrW(dialog,DWLP_MSGRESULT,(LONG_PTR)ui->status_id); return TRUE; }
#endif
    if (message==WM_ERASEBKGND) return TRUE;
    if (message==WM_PAINT) { ui_paint(dialog,ui); return TRUE; }
    if (message==WM_DPICHANGED) { ui_layout(dialog,ui); return TRUE; }
    if (message==WM_LBUTTONDOWN || message==WM_RBUTTONDOWN || message==WM_MBUTTONDOWN || message==WM_NCLBUTTONDOWN)
        SendMessageW(dialog,WM_CHANGEUISTATE,MAKEWPARAM(UIS_SET,UISF_HIDEFOCUS),0);
    if (message==WM_SETCURSOR && LOWORD(lparam)==HTCLIENT) {
        int id=GetDlgCtrlID((HWND)wparam);
        if (id==UI_LANGUAGE_ZH || id==UI_LANGUAGE_EN) { SetCursor(LoadCursorW(NULL,IDC_HAND)); return TRUE; }
    }
    if (message==WM_CONTEXTMENU) {
        HWND control=(HWND)wparam; int id=GetDlgCtrlID(control);
        if (id==UI_LANGUAGE_ZH || id==UI_LANGUAGE_EN) {
            HMENU menu=CreatePopupMenu(); POINT point; UINT command=0;
            if (!menu) return TRUE;
            if (lparam==(LPARAM)-1) { RECT r; GetWindowRect(control,&r); point=(POINT){r.left,r.bottom}; }
            else point=(POINT){(short)LOWORD(lparam),(short)HIWORD(lparam)};
            AppendMenuW(menu,MF_STRING|(ui_language_preference_current()==UI_LANG_AUTO?MF_CHECKED:0),UI_LANGUAGE_SYSTEM,ui_tr(TXT_FOLLOW_SYSTEM));
            command=TrackPopupMenu(menu,TPM_RETURNCMD|TPM_NONOTIFY|TPM_RIGHTBUTTON,point.x,point.y,0,dialog,NULL);
            DestroyMenu(menu);
            if (command==UI_LANGUAGE_SYSTEM) SendMessageW(dialog,WM_COMMAND,UI_LANGUAGE_SYSTEM,0);
            return TRUE;
        }
    }
    if (message==WM_CTLCOLORSTATIC || message==WM_CTLCOLORBTN || message==WM_CTLCOLOREDIT) {
        HDC dc=(HDC)wparam; HWND control=(HWND)lparam; wchar_t klass[16];
        int enabled=IsWindowEnabled(control),tinted;
        GetClassNameW(control,klass,16); tinted=!enabled && !_wcsicmp(klass,L"Edit");
        SetTextColor(dc,enabled?RGB(54,75,94):RGB(140,151,164));
        SetBkMode(dc,tinted?OPAQUE:TRANSPARENT); SetBkColor(dc,tinted?RGB(242,245,248):RGB(255,255,255));
        return (INT_PTR)(tinted?ui->disabled:ui->white);
    }
    if (message==WM_DRAWITEM) {
        DRAWITEMSTRUCT *item=(DRAWITEMSTRUCT *)lparam; RECT r=item->rcItem; HDC dc=item->hDC;
        HBRUSH brush; HPEN pen; HGDIOBJ old_brush,old_pen,old_font; int primary=item->CtlID==IDOK;
        int show_focus=(item->itemState&ODS_FOCUS) && !(item->itemState&ODS_NOFOCUSRECT);
        COLORREF fill=primary?RGB(52,126,155):RGB(249,252,254),border=primary?RGB(52,126,155):RGB(187,207,221);
        if (item->CtlID==UI_LANGUAGE_ZH || item->CtlID==UI_LANGUAGE_EN) {
            int active=ui_language_current()==(item->CtlID==UI_LANGUAGE_EN?UI_LANG_EN_US:UI_LANG_ZH_CN);
            wchar_t text[16]; SIZE size;
            FillRect(dc,&r,ui->footer); old_font=SelectObject(dc,ui->fonts[1]);
            SetBkMode(dc,TRANSPARENT); SetTextColor(dc,active?RGB(52,126,155):RGB(117,132,149));
            GetWindowTextW(item->hwndItem,text,16);
            DrawTextW(dc,text,-1,&r,DT_CENTER|DT_VCENTER|DT_SINGLELINE);
            if (active) {
                int x,y=r.bottom-ui_px(ui,5);
                GetTextExtentPoint32W(dc,text,(int)wcslen(text),&size); x=(r.left+r.right-size.cx)/2;
                pen=CreatePen(PS_SOLID,ui_px(ui,1),RGB(83,155,180)); old_pen=SelectObject(dc,pen);
                MoveToEx(dc,x,y,NULL); LineTo(dc,x+size.cx,y); SelectObject(dc,old_pen); DeleteObject(pen);
            }
            if (show_focus) { RECT focus=r; InflateRect(&focus,-ui_px(ui,3),-ui_px(ui,4)); DrawFocusRect(dc,&focus); }
            SelectObject(dc,old_font); return TRUE;
        }
        if (item->CtlID==UI_ADVANCED) {
            FillRect(dc,&r,ui->white); old_font=SelectObject(dc,ui->fonts[2]); SetBkMode(dc,TRANSPARENT); SetTextColor(dc,RGB(38,62,82));
            DrawTextW(dc,ui_tr(TXT_ADVANCED),-1,&r,DT_LEFT|DT_VCENTER|DT_SINGLELINE);
            SelectObject(dc,ui->fonts[1]); SetTextColor(dc,RGB(112,131,148));
            DrawTextW(dc,ui->expanded?L"▾":L"▸",-1,&r,DT_RIGHT|DT_VCENTER|DT_SINGLELINE);
            if (show_focus) { RECT focus=r; InflateRect(&focus,-ui_px(ui,3),-ui_px(ui,4)); DrawFocusRect(dc,&focus); }
            SelectObject(dc,old_font); return TRUE;
        }
        FillRect(dc,&r,ui->footer);
        if (item->itemState&ODS_SELECTED) fill=primary?RGB(40,106,133):RGB(231,240,246);
        brush=CreateSolidBrush(fill); pen=CreatePen(PS_SOLID,1,border);
        old_brush=SelectObject(dc,brush); old_pen=SelectObject(dc,pen);
        RoundRect(dc,r.left,r.top,r.right,r.bottom,ui_px(ui,10),ui_px(ui,10));
        old_font=SelectObject(dc,ui->fonts[0]); SetBkMode(dc,TRANSPARENT); SetTextColor(dc,primary?RGB(255,255,255):RGB(65,91,112));
        {
            wchar_t text[32]; GetWindowTextW(item->hwndItem,text,32);
            DrawTextW(dc,text,-1,&r,DT_CENTER|DT_VCENTER|DT_SINGLELINE);
        }
        if (show_focus) { InflateRect(&r,-4,-4); DrawFocusRect(dc,&r); }
        SelectObject(dc,old_font); SelectObject(dc,old_pen); SelectObject(dc,old_brush); DeleteObject(pen); DeleteObject(brush); return TRUE;
    }
#ifdef SHELL_SELF_TEST
    if (message==WM_TIMER && wparam==3 && localization_dialog_smoke) {
        KillTimer(dialog,3); ui_finish_dialog(dialog,ui,localization_dialog_test(dialog,ui)?IDOK:-1); return TRUE;
    }
    if (message==WM_TIMER && wparam==1 && runtime_dialog_smoke && ui->runtime) {
        if (runtime_smoke_continue && WaitForSingleObject(runtime_smoke_continue,0)!=WAIT_OBJECT_0) return TRUE;
        if (!ui->was_ready) {
            if (IsWindowEnabled(GetDlgItem(dialog,IDOK))) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
            InterlockedExchange(&live_settings_ready,1); notify_runtime_status();
            if (ui->runtime!=UI_RUNTIME_BACKGROUND) SendMessageW(dialog,UI_REFRESH_RUNTIME,0,0);
            return TRUE;
        }
        KillTimer(dialog,1);
        if (ui->runtime==UI_RUNTIME_BACKGROUND) {
            if (!IsIconic(dialog)) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
            ShowWindow(dialog,SW_RESTORE); SetActiveWindow(dialog);
            if (!localization_focus_cues(dialog)) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
        }
        if (IsWindowEnabled(GetDlgItem(dialog,UI_URL)) || IsWindowEnabled(GetDlgItem(dialog,UI_LOCAL)) ||
            IsWindowEnabled(GetDlgItem(dialog,UI_DATA)) || IsWindowEnabled(GetDlgItem(dialog,UI_REGISTRY)) || IsWindowEnabled(GetDlgItem(dialog,UI_TOUCH)) ||
            IsWindowEnabled(GetDlgItem(dialog,UI_SERVER_SELECT)) ||
            IsWindowEnabled(GetDlgItem(dialog,UI_ANTI_HX)) ||
            !IsWindowEnabled(GetDlgItem(dialog,UI_ACCOUNT)) || !IsWindowVisible(GetDlgItem(dialog,UI_TCP)) ||
            !IsWindowVisible(GetDlgItem(dialog,UI_CAPTURE)) || !IsWindowVisible(GetDlgItem(dialog,UI_TOUCH)) ||
            !IsWindowVisible(GetDlgItem(dialog,UI_SERVER_SELECT))) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
        SendDlgItemMessageW(dialog,UI_API,BM_CLICK,0,0); SendDlgItemMessageW(dialog,UI_FADE,BM_CLICK,0,0);
        SendDlgItemMessageW(dialog,UI_TCP,BM_CLICK,0,0); SendDlgItemMessageW(dialog,UI_CAPTURE,BM_CLICK,0,0);
        SetDlgItemTextW(dialog,UI_ACCOUNT,L"live-ui-test"); SendMessageW(dialog,WM_COMMAND,IDOK,0);
        if (setting_enabled(&redirect_api) || setting_enabled(&camera_fade) || setting_enabled(&tcp_only) ||
            !setting_enabled(&capture_messages) || wcscmp(selected_open_id,L"live-ui-test") ||
            !wcsstr(ui->status,ui_language_current()==UI_LANG_EN_US?L"Settings saved and applied.":L"已保存并生效")) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
        SendMessageW(dialog,WM_CLOSE,0,0);
        if (!IsIconic(dialog)) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
        ShowWindow(dialog,SW_RESTORE);
        if (ui->runtime==UI_RUNTIME_BACKGROUND && runtime_smoke_complete) SetEvent(runtime_smoke_complete);
        else ui_finish_dialog(dialog,ui,IDOK);
        return TRUE;
    }
    if (message==WM_TIMER && wparam==1 && account_dialog_smoke && !ui->runtime) {
        static const int switches[]={UI_API,UI_LOCAL,UI_DATA,UI_REGISTRY,UI_FADE,UI_ANTI_HX,UI_TCP,UI_CAPTURE,UI_TOUCH,UI_SERVER_SELECT}; size_t i; RECT a,b;
        KillTimer(dialog,1); SetActiveWindow(dialog);
        if (!SendMessageW(dialog,WM_GETICON,ICON_BIG,0) || !SendMessageW(dialog,WM_GETICON,ICON_SMALL,0)) {
            ui_finish_dialog(dialog,ui,-1); return TRUE;
        }
        GetWindowRect(GetDlgItem(dialog,UI_API),&a); GetWindowRect(GetDlgItem(dialog,UI_LOCAL),&b);
        if (a.left!=b.left || ui_checked(dialog,UI_ANTI_HX)) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
        { static const int other[]={UI_DATA,UI_REGISTRY,UI_FADE,UI_ANTI_HX},advanced[]={UI_TCP,UI_CAPTURE,UI_TOUCH,UI_SERVER_SELECT};
          for (i=0;i<4;++i) {
              GetWindowRect(GetDlgItem(dialog,other[i]),&a); GetWindowRect(GetDlgItem(dialog,advanced[i]),&b);
              if (a.left!=b.left || a.right!=b.right) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
          } }
        SendDlgItemMessageW(dialog,UI_ADVANCED,BM_CLICK,0,0);
        if (!IsWindowVisible(GetDlgItem(dialog,UI_TCP)) || !IsWindowVisible(GetDlgItem(dialog,UI_CAPTURE)) ||
            !IsWindowVisible(GetDlgItem(dialog,UI_TOUCH)) || !IsWindowVisible(GetDlgItem(dialog,UI_SERVER_SELECT)) ||
            ui_checked(dialog,UI_SERVER_SELECT)) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
        for (i=0;i<sizeof(switches)/sizeof(switches[0]);++i) SendDlgItemMessageW(dialog,switches[i],BM_CLICK,0,0);
        if (IsWindowEnabled(GetDlgItem(dialog,UI_URL)) || IsWindowEnabled(GetDlgItem(dialog,UI_ACCOUNT))) { ui_finish_dialog(dialog,ui,-1); return TRUE; }
        SendMessageW(dialog,WM_COMMAND,IDOK,0); return TRUE;
    }
#endif
    if (message==UI_STOP_RUNTIME && ui->runtime) { ui_finish_dialog(dialog,ui,IDOK); return TRUE; }
    if (message==UI_REFRESH_RUNTIME && ui->runtime) {
        InterlockedExchange(&runtime_status_pending,0);
        ui_refresh_runtime_status(dialog,ui);
        return TRUE;
    }
    if (message==WM_COMMAND) {
        int id=LOWORD(wparam);
        if (((id==UI_LANGUAGE_ZH || id==UI_LANGUAGE_EN) && HIWORD(wparam)==BN_CLICKED) || id==UI_LANGUAGE_SYSTEM) {
            int language=id==UI_LANGUAGE_SYSTEM?UI_LANG_AUTO:id==UI_LANGUAGE_EN?UI_LANG_EN_US:UI_LANG_ZH_CN;
            if (language!=UI_LANG_AUTO && language==ui_language_preference_current()) return TRUE;
            if (!save_language_preference(ui->config,language)) {
                if (ui->status_id!=TXT_ERROR_LANGUAGE_SAVE) ui->language_error_status=ui->status_id;
                ui_status(dialog,ui,TXT_ERROR_LANGUAGE_SAVE);
            } else {
                if (ui->status_id==TXT_ERROR_LANGUAGE_SAVE) ui->status_id=ui->language_error_status;
                ui_refresh_language(dialog,ui);
            }
            return TRUE;
        }
        if (id==UI_API || id==UI_LOCAL) {
            ui_enable_fields(dialog);
            if (ui->runtime) ui_status(dialog,ui,TXT_STATUS_UNSAVED);
            return TRUE;
        }
        if (ui->runtime && (id==UI_FADE || id==UI_TCP || id==UI_CAPTURE || (id==UI_ACCOUNT && HIWORD(wparam)==EN_CHANGE)))
            ui_status(dialog,ui,TXT_STATUS_UNSAVED);
        if (id==UI_ADVANCED) {
            ui->expanded=!ui->expanded; ShowWindow(GetDlgItem(dialog,UI_TCP),ui->expanded?SW_SHOW:SW_HIDE);
            ShowWindow(GetDlgItem(dialog,UI_CAPTURE),ui->expanded?SW_SHOW:SW_HIDE);
            ShowWindow(GetDlgItem(dialog,UI_TOUCH),ui->expanded?SW_SHOW:SW_HIDE);
            ShowWindow(GetDlgItem(dialog,UI_SERVER_SELECT),ui->expanded?SW_SHOW:SW_HIDE);
            InvalidateRect(dialog,NULL,FALSE); return TRUE;
        }
        if (id==IDOK) {
            if (ui->runtime) {
                LiveSettings next; wchar_t directory[32768],*slash; TextId failure;
                snapshot_live_settings(&next);
                next.api=ui_checked(dialog,UI_API); next.fade=ui_checked(dialog,UI_FADE);
                next.tcp=ui_checked(dialog,UI_TCP); next.capture=ui_checked(dialog,UI_CAPTURE);
                GetDlgItemTextW(dialog,UI_ACCOUNT,next.open_id,129);
                wcscpy(directory,ui->config); slash=wcsrchr(directory,L'\\');
                if (slash) *slash=0;
                failure=slash?apply_live_settings(ui->config,directory,&next):TXT_ERROR_DIRECTORY;
                ui_status(dialog,ui,failure?failure:TXT_STATUS_SAVED);
                return TRUE;
            }
            redirect_api=ui_checked(dialog,UI_API); local_account=ui_checked(dialog,UI_LOCAL);
            redirect_appdata=ui_checked(dialog,UI_DATA); redirect_registry=ui_checked(dialog,UI_REGISTRY);
            camera_fade=ui_checked(dialog,UI_FADE); tcp_only=ui_checked(dialog,UI_TCP);
            capture_messages=ui_checked(dialog,UI_CAPTURE);
            touch_mode=ui_checked(dialog,UI_TOUCH);
            show_debug_server_select=ui_checked(dialog,UI_SERVER_SELECT);
            anti_hx=ui_checked(dialog,UI_ANTI_HX);
            GetDlgItemTextW(dialog,UI_URL,api_url,1024); GetDlgItemTextW(dialog,UI_ACCOUNT,selected_open_id,129);
            if (redirect_api && !normalize_api_url()) {
                MessageBoxW(dialog,ui_tr(TXT_ERROR_URL_INPUT),ui_tr(TXT_URL_TITLE),MB_OK|MB_ICONINFORMATION);
                SetFocus(GetDlgItem(dialog,UI_URL)); return TRUE;
            }
            if (local_account && !valid_open_id(selected_open_id)) {
                MessageBoxW(dialog,ui_tr(TXT_ERROR_ACCOUNT_INPUT),ui_tr(TXT_ACCOUNT_SECTION),MB_OK|MB_ICONINFORMATION);
                SetFocus(GetDlgItem(dialog,UI_ACCOUNT)); return TRUE;
            }
            if (!save_config(ui->config)) { MessageBoxW(dialog,ui_tr(TXT_ERROR_SAVE_INPUT),ui_tr(TXT_ERROR_SAVE_TITLE),MB_OK|MB_ICONERROR); return TRUE; }
            ui_finish_dialog(dialog,ui,IDOK); return TRUE;
        }
        if (id==IDCANCEL) { if (ui->runtime) ShowWindow(dialog,SW_MINIMIZE); else ui_finish_dialog(dialog,ui,IDCANCEL); return TRUE; }
    }
    if (message==WM_CLOSE) { if (ui->runtime) ShowWindow(dialog,SW_MINIMIZE); else ui_finish_dialog(dialog,ui,IDCANCEL); return TRUE; }
    return FALSE;
}
static int show_settings_dialog_mode(HINSTANCE instance,const wchar_t *config,int runtime) {
    union { DWORD align; BYTE bytes[256]; } buffer; DLGTEMPLATE *layout=(DLGTEMPLATE *)buffer.bytes; WORD *tail;
    const wchar_t title[]=L"LurukaPS"; LauncherDialog ui={0}; INT_PTR result; size_t i;
    INITCOMMONCONTROLSEX controls={sizeof(controls),ICC_STANDARD_CLASSES}; InitCommonControlsEx(&controls);
    memset(&buffer,0,sizeof(buffer)); ui.config=config; ui.runtime=runtime; ui.dialog_result=-1;
    layout->style=WS_POPUP|WS_CAPTION|WS_SYSMENU|WS_CLIPCHILDREN|DS_MODALFRAME|DS_CENTER;
    if (runtime) layout->style|=WS_MINIMIZEBOX;
    if (runtime==UI_RUNTIME_BACKGROUND) layout->dwExtendedStyle=WS_EX_APPWINDOW;
    layout->cx=480; layout->cy=420; tail=(WORD *)(buffer.bytes+sizeof(DLGTEMPLATE));
    *tail++=0; *tail++=0; memcpy(tail,title,sizeof(title));
    if (runtime==UI_RUNTIME_BACKGROUND) {
        HWND dialog=CreateDialogIndirectParamW(instance,layout,NULL,launcher_dialog_proc,(LPARAM)&ui); MSG message;
        if (dialog && IsWindow(dialog)) {
            if (WaitForSingleObject(runtime_window_stop,0)==WAIT_OBJECT_0) ui_finish_dialog(dialog,&ui,IDOK);
            else {
                ShowWindow(dialog,SW_SHOWMINNOACTIVE);
                log_line("Runtime settings available in taskbar immediately (minimized, no activation; no game/client readiness wait)");
                InterlockedExchangePointer(&runtime_window,dialog);
                InterlockedExchange(&runtime_status_pending,0); notify_runtime_status();
#ifdef SHELL_SELF_TEST
                SetEvent(runtime_window_created);
#endif
            }
            while (IsWindow(dialog)) {
                int received=GetMessageW(&message,NULL,0,0);
                if (received<=0) { ui_finish_dialog(dialog,&ui,received<0?-1:IDCANCEL); break; }
                if (message.message!=UI_REFRESH_RUNTIME && InterlockedCompareExchange(&runtime_status_pending,0,0))
                    SendMessageW(dialog,UI_REFRESH_RUNTIME,0,0);
                if (!IsDialogMessageW(dialog,&message)) { TranslateMessage(&message); DispatchMessageW(&message); }
            }
        }
        result=ui.dialog_result;
    } else result=DialogBoxIndirectParamW(instance,layout,NULL,launcher_dialog_proc,(LPARAM)&ui);
    for (i=0;i<4;++i) if (ui.fonts[i]) DeleteObject(ui.fonts[i]);
    if (ui.banner) DeleteObject(ui.banner);
    if (ui.white) DeleteObject(ui.white);
    if (ui.disabled) DeleteObject(ui.disabled);
    if (ui.footer) DeleteObject(ui.footer);
    return result==IDOK?1:result==IDCANCEL?0:-1;
}
static int show_settings_dialog(HINSTANCE instance,const wchar_t *config) { return show_settings_dialog_mode(instance,config,UI_LAUNCH); }
static DWORD WINAPI runtime_settings_thread(void *unused) {
    int result; (void)unused;
    /* Create the minimized settings independently of game/network progress.
     * Only the Save button waits for the managed hooks to become ready. */
    SetEvent(runtime_window_started);
    if (WaitForSingleObject(runtime_window_stop,0)==WAIT_OBJECT_0) return 0;
    result=show_settings_dialog_mode(GetModuleHandleW(NULL),runtime_window_config,UI_RUNTIME_BACKGROUND);
    if (result<0) log_line("Cannot create runtime settings window; game remains running");
    InterlockedExchangePointer(&runtime_window,NULL);
    InterlockedExchange(&runtime_status_pending,0);
    return result<0?1:0;
}
static void stop_runtime_settings_window(void) {
    HWND window;
    if (!runtime_window_thread) return;
    SetEvent(runtime_window_stop); window=(HWND)InterlockedCompareExchangePointer(&runtime_window,NULL,NULL);
    if (window) PostMessageW(window,UI_STOP_RUNTIME,0,0);
    if (WaitForSingleObject(runtime_window_thread,5000)!=WAIT_OBJECT_0) {
        log_line("Runtime settings thread did not stop before process shutdown"); ExitProcess(1);
    }
    CloseHandle(runtime_window_thread); CloseHandle(runtime_window_stop); CloseHandle(runtime_window_started);
    runtime_window_thread=runtime_window_stop=runtime_window_started=NULL;
#ifdef SHELL_SELF_TEST
    CloseHandle(runtime_window_created); runtime_window_created=NULL;
#endif
}
static int start_runtime_settings_window(const wchar_t *config) {
    wcscpy(runtime_window_config,config);
    runtime_window_stop=CreateEventW(NULL,TRUE,FALSE,NULL); runtime_window_started=CreateEventW(NULL,TRUE,FALSE,NULL);
    if (!runtime_window_stop || !runtime_window_started) goto fail;
#ifdef SHELL_SELF_TEST
    runtime_window_created=CreateEventW(NULL,TRUE,FALSE,NULL);
    if (!runtime_window_created) goto fail;
#endif
    runtime_window_thread=CreateThread(NULL,0,runtime_settings_thread,NULL,0,NULL);
    if (!runtime_window_thread) goto fail;
    if (WaitForSingleObject(runtime_window_started,5000)!=WAIT_OBJECT_0) { stop_runtime_settings_window(); return 0; }
    return 1;
fail:
    if (runtime_window_stop) CloseHandle(runtime_window_stop);
    if (runtime_window_started) CloseHandle(runtime_window_started);
#ifdef SHELL_SELF_TEST
    if (runtime_window_created) CloseHandle(runtime_window_created);
    runtime_window_created=NULL;
#endif
    runtime_window_stop=runtime_window_started=NULL; return 0;
}
