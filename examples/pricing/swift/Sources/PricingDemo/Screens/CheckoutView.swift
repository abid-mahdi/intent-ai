import SwiftUI

public struct CheckoutView: View {
    private let checkout: CheckoutState

    public init(checkout: CheckoutState) {
        self.checkout = checkout
    }

    private var currency: Decimal.FormatStyle.Currency {
        .currency(code: Locale.current.currency?.identifier ?? "USD")
    }

    public var body: some View {
        VStack(spacing: 16) {
            if checkout.basket.items.isEmpty {
                Text("Your basket is empty")
                    .accessibilityIdentifier("emptyMessage")
            } else {
                ScrollView {
                    VStack(spacing: 8) {
                        ForEach(Array(checkout.basket.items.enumerated()), id: \.offset) { _, item in
                            HStack {
                                Text("\(item.quantity) × \(item.name)")
                                Spacer()
                                Text(item.price * Decimal(item.quantity), format: currency)
                            }
                            .padding()
                            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 16))
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("itemList")

                Text(checkout.total, format: currency)
                    .font(.largeTitle.bold())
                    .accessibilityIdentifier("totalLabel")

                if checkout.isPaying {
                    ProgressView()
                        .accessibilityIdentifier("spinner")
                }

                Button("Pay") {
                    Task { await checkout.pay() }
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .disabled(checkout.isPaying)
                .accessibilityIdentifier("payButton")
            }
        }
        .padding()
        .fontDesign(.rounded)
        .tint(.orange)
    }
}
