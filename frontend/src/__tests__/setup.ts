/**
 * Vitest 全局测试环境初始化
 * 为依赖 IndexedDB 的同步/草稿服务提供内存假实现，并在每个用例间重置。
 */
import 'fake-indexeddb/auto'
