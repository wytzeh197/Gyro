#import <Foundation/Foundation.h>
#import <dispatch/dispatch.h>
#import <sys/sysctl.h>

// The application owns one monitor for its process lifetime. All callbacks
// run on the main queue. Pressure flags are reported as 0/1/2, or -1 if unknown.
void gyro_start_mac_resources(void (*publish)(uint64_t, size_t, int, bool, bool)) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSProcessInfo *info = NSProcessInfo.processInfo;
        uint64_t bytes = info.physicalMemory;
        size_t processors = info.activeProcessorCount;
        __block int pressure = -1;
        int initial = 0;
        size_t size = sizeof(initial);
        if (sysctlbyname("kern.memorystatus_vm_pressure_level", &initial, &size, NULL, 0) == 0) {
            if (initial == DISPATCH_MEMORYPRESSURE_NORMAL) pressure = 0;
            if (initial == DISPATCH_MEMORYPRESSURE_WARN) pressure = 1;
            if (initial == DISPATCH_MEMORYPRESSURE_CRITICAL) pressure = 2;
        }
        void (^update)(void) = ^{
            publish(bytes, processors, pressure, info.lowPowerModeEnabled,
                    info.thermalState >= NSProcessInfoThermalStateSerious);
        };
        for (NSNotificationName name in @[NSProcessInfoPowerStateDidChangeNotification,
                                         NSProcessInfoThermalStateDidChangeNotification]) {
            [NSNotificationCenter.defaultCenter addObserverForName:name object:nil
                queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification * __unused note) { update(); }];
        }
        static dispatch_source_t source;
        source = dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
            DISPATCH_MEMORYPRESSURE_NORMAL | DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL,
            dispatch_get_main_queue());
        if (source) {
            dispatch_source_set_event_handler(source, ^{
                unsigned long flags = dispatch_source_get_data(source);
                pressure = flags & DISPATCH_MEMORYPRESSURE_CRITICAL ? 2 :
                           flags & DISPATCH_MEMORYPRESSURE_WARN ? 1 : 0;
                update();
            });
            dispatch_resume(source);
        }
        update();
    });
}
