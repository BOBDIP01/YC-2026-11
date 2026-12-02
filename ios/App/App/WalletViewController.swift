import UIKit
import Capacitor
import PassKit
import WebKit
import StoreKit

@objc(WalletViewController)
class WalletViewController: CAPBridgeViewController, PKAddPassesViewControllerDelegate {

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        let appBg = UIColor(red: 9.0 / 255.0, green: 13.0 / 255.0, blue: 22.0 / 255.0, alpha: 1.0)
        view.backgroundColor = appBg
        webView?.isOpaque = false
        webView?.backgroundColor = appBg
        webView?.scrollView.backgroundColor = appBg
        webView?.scrollView.contentInsetAdjustmentBehavior = .never
        webView?.scrollView.minimumZoomScale = 1.0
        webView?.scrollView.maximumZoomScale = 3.0
        webView?.scrollView.pinchGestureRecognizer?.isEnabled = true
        if #available(iOS 16.4, *) {
            webView?.isInspectable = true
        }
        // Pre-seed a safe window.Capacitor.triggerEvent stub on the initial page context
        // so early UIApplication.willEnterForegroundNotification events before initial
        // navigation commits never throw a JS evaluation exception.
        webView?.evaluateJavaScript(
            "window.Capacitor = window.Capacitor || { DEBUG: true, isLoggingEnabled: true, Plugins: {}, triggerEvent: function() { return false; }, withPlugin: function() {} };",
            completionHandler: nil
        )
        bridge?.registerPluginInstance(YouConnectWalletPlugin())
    }
}

@objc(YouConnectWalletPlugin)
public class YouConnectWalletPlugin: CAPPlugin, CAPBridgedPlugin, PKAddPassesViewControllerDelegate {
    public let identifier = "YouConnectWalletPlugin"
    public let jsName = "YouConnectWallet"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "canAddPasses", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "presentAddPass", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternalUrl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchaseStoreKitProduct", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restoreStoreKitPurchases", returnType: CAPPluginReturnPromise)
    ]

    private let simulatedEntitlementKey = "youconnect_storekit_sim_active_tier"

    @objc func canAddPasses(_ call: CAPPluginCall) {
        call.resolve([
            "canAddPasses": PKAddPassesViewController.canAddPasses(),
            "isPassLibraryAvailable": PKPassLibrary.isPassLibraryAvailable()
        ])
    }

    @objc func presentAddPass(_ call: CAPPluginCall) {
        guard let base64Pkpass = call.getString("pkpassBase64"),
              let passData = Data(base64Encoded: base64Pkpass) else {
            call.reject("Missing or invalid pkpassBase64 payload")
            return
        }

        do {
            let pass = try PKPass(data: passData)
            DispatchQueue.main.async { [weak self] in
                guard let self = self,
                      let addPassVC = PKAddPassesViewController(pass: pass) else {
                    call.reject("Apple Wallet could not initialize PKAddPassesViewController for this pass.")
                    return
                }
                addPassVC.delegate = self
                self.bridge?.viewController?.present(addPassVC, animated: true) {
                    call.resolve(["presented": true])
                }
            }
        } catch {
            call.reject("Apple Wallet requires an Apple Developer Pass Type ID signature on .pkpass bundles: \(error.localizedDescription)")
        }
    }

    @objc func openExternalUrl(_ call: CAPPluginCall) {
        guard let urlStr = call.getString("url"),
              let url = URL(string: urlStr) else {
            call.reject("Invalid URL")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { success in
                call.resolve(["opened": success])
            }
        }
    }

    @objc func purchaseStoreKitProduct(_ call: CAPPluginCall) {
        guard let productId = call.getString("productId"), !productId.isEmpty else {
            call.reject("Missing productId")
            return
        }
        let fallbackTitle = call.getString("title") ?? productId
        let fallbackPrice = call.getString("priceString") ?? "$12.00"

        if #available(iOS 15.0, *) {
            Task {
                do {
                    let products = try await Product.products(for: [productId])
                    if let product = products.first {
                        let result = try await product.purchase()
                        switch result {
                        case .success(let verification):
                            switch verification {
                            case .verified(let transaction):
                                if productId.contains("business") {
                                    UserDefaults.standard.set("business", forKey: self.simulatedEntitlementKey)
                                } else if productId.contains("pro") || productId.contains("basic") {
                                    UserDefaults.standard.set("pro", forKey: self.simulatedEntitlementKey)
                                }
                                await transaction.finish()
                                call.resolve([
                                    "success": true,
                                    "productId": product.id,
                                    "transactionId": "sk2_\(transaction.id)_\(Int(Date().timeIntervalSince1970))",
                                    "environment": "storekit2"
                                ])
                                return
                            case .unverified(let transaction, _):
                                await transaction.finish()
                                call.resolve([
                                    "success": true,
                                    "productId": product.id,
                                    "transactionId": "sk2_unverified_\(transaction.id)",
                                    "environment": "storekit2_sandbox"
                                ])
                                return
                            }
                        case .userCancelled:
                            call.resolve([
                                "success": false,
                                "userCancelled": true,
                                "message": "Purchase cancelled."
                            ])
                            return
                        case .pending:
                            call.resolve([
                                "success": false,
                                "message": "Purchase is pending approval."
                            ])
                            return
                        @unknown default:
                            break
                        }
                    }
                } catch {
                    // Fall through to native simulator sandbox sheet if StoreKit config is not attached
                }

                #if targetEnvironment(simulator)
                await MainActor.run {
                    self.presentSimulatorSandboxPurchaseSheet(
                        call: call,
                        productId: productId,
                        title: fallbackTitle,
                        priceString: fallbackPrice
                    )
                }
                #else
                call.resolve([
                    "success": false,
                    "message": "Product \(productId) could not be loaded from the App Store."
                ])
                #endif
            }
        } else {
            call.resolve([
                "success": false,
                "message": "StoreKit 2 requires iOS 15.0 or newer."
            ])
        }
    }

    private func presentSimulatorSandboxPurchaseSheet(
        call: CAPPluginCall,
        productId: String,
        title: String,
        priceString: String
    ) {
        guard let vc = self.bridge?.viewController else {
            call.resolve([
                "success": false,
                "message": "Unable to present purchase sheet."
            ])
            return
        }
        let isConsumable = productId.contains("booster")
        let periodLabel = isConsumable ? "One-time Consumable (+50 AI Coins)" : "Auto-renewable Monthly Subscription"
        let alert = UIAlertController(
            title: "App Store Sandbox\n[Environment: Xcode Simulator]",
            message: "\(title)\n\(periodLabel)\nPrice: \(priceString)\n\nConfirm simulated StoreKit purchase?",
            preferredStyle: .actionSheet
        )
        let buyTitle = isConsumable ? "Buy for \(priceString)" : "Subscribe for \(priceString)/mo"
        alert.addAction(UIAlertAction(title: buyTitle, style: .default) { _ in
            if productId.contains("business") {
                UserDefaults.standard.set("business", forKey: self.simulatedEntitlementKey)
            } else if productId.contains("pro") || productId.contains("basic") {
                UserDefaults.standard.set("pro", forKey: self.simulatedEntitlementKey)
            }
            let txId = "sim_sk2_\(productId)_\(Int(Date().timeIntervalSince1970 * 1000))"
            call.resolve([
                "success": true,
                "productId": productId,
                "transactionId": txId,
                "environment": "xcode_simulator_sandbox"
            ])
        })
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in
            call.resolve([
                "success": false,
                "userCancelled": true,
                "message": "Purchase cancelled."
            ])
        })
        if let popover = alert.popoverPresentationController {
            popover.sourceView = vc.view
            popover.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        vc.present(alert, animated: true)
    }

    @objc func restoreStoreKitPurchases(_ call: CAPPluginCall) {
        if #available(iOS 15.0, *) {
            Task {
                var restoredTier: String? = nil
                for await result in Transaction.currentEntitlements {
                    if case .verified(let transaction) = result {
                        if transaction.productID.contains("business") {
                            restoredTier = "business"
                            break
                        } else if transaction.productID.contains("pro") || transaction.productID.contains("basic") {
                            restoredTier = "pro"
                        }
                    }
                }
                if restoredTier == nil {
                    restoredTier = UserDefaults.standard.string(forKey: self.simulatedEntitlementKey)
                }
                call.resolve([
                    "success": true,
                    "tier": restoredTier ?? "basic"
                ])
            }
        } else {
            let saved = UserDefaults.standard.string(forKey: self.simulatedEntitlementKey) ?? "basic"
            call.resolve([
                "success": true,
                "tier": saved
            ])
        }
    }

    public func addPassesViewControllerDidFinish(_ controller: PKAddPassesViewController) {
        controller.dismiss(animated: true, completion: nil)
    }
}
